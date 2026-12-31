/**
 * Payment-request relay (issue #C). Stores and forwards only.
 *
 * merchant phone ─POST /v1/relay/requests─▶ relay ◀─GET /v1/relay/devices/:hash/requests─ owner's phone
 * owner's phone ─POST /v1/relay/requests/:id/result─▶ relay ◀─GET /v1/relay/requests/:id─ merchant phone
 *
 * The relay holds no keys and signs nothing. Every request carries the
 * merchant's signature over all its fields (checked here and again on the
 * owner's phone), so the relay can't change an amount or a payee. The owner
 * signs payment_escrow.authorize on their own phone and submits it to
 * Stellar themselves; the relay is only told the transaction hash, which the
 * merchant can check on-chain. Requests vanish a couple of minutes after
 * they expire.
 *
 * No API key: requests are authenticated by Stellar signatures instead.
 * Polling and reporting a result need a signature over
 * `noir-relay:<action>\n<deviceHash or id>\n<unix seconds>` from the card's
 * owner or its agent, as device_registry and agent_registry name them. (The
 * agent key is the one on the owner's phone that can pay, so signing with it
 * proves nothing more than the payment itself would.)
 */
import { randomBytes } from 'node:crypto'
import {
  normalizeDeviceHash, relayAuthBytes, verifyPaymentRequest, verifyStellarSignature,
  type NoirPaymentRequest, type SignedPaymentRequest,
} from '@noirx402/agent-sdk'
import { ReplayCache } from './replay.js'

export type RelayStatus = 'pending' | 'paid' | 'declined' | 'expired'

/**
 * The card PIN the cardholder typed on the merchant's phone, sealed to the
 * card's agent key (X25519 + XChaCha20-Poly1305) and bound to the request's
 * signed bytes. The relay can't read it and only passes it on; the owner's
 * phone opens and checks it. Hex fields.
 */
export interface SealedPin { v: 1; epk: string; nonce: string; ct: string }

/** A well-formed sealed PIN, copied field by field, or null. */
export function cleanSealedPin(raw: unknown): SealedPin | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Record<string, unknown>
  const hex = (v: unknown, min: number, max: number) =>
    typeof v === 'string' && v.length >= min && v.length <= max && v.length % 2 === 0 && /^[0-9a-f]+$/.test(v)
  if (p.v !== 1 || !hex(p.epk, 64, 64) || !hex(p.nonce, 48, 48) || !hex(p.ct, 34, 128)) return null
  return { v: 1, epk: p.epk as string, nonce: p.nonce as string, ct: p.ct as string }
}

export interface RelayEntry {
  id: string
  signed: SignedPaymentRequest
  /** Sealed card PIN, forwarded as is to the owner's phone. */
  pin?: SealedPin
  status: RelayStatus
  txHash?: string
  reason?: string
  receivedAt: number
}

/** Short: a card whose owner or agent changed stops answering to the old keys quickly. */
const SIGNER_CACHE_MS = 30_000
const MAX_SIGNER_CACHE = 10_000
const AUTH_WINDOW_SEC = 60
const KEEP_AFTER_EXPIRY_MS = 2 * 60_000
const MAX_PENDING_PER_DEVICE = 20
/** One merchant key can hold only a few of a card's open slots, so it can't crowd out other shops. */
const MAX_PENDING_PER_MERCHANT_DEVICE = 3
const MAX_ENTRIES = 50_000
/** A paid tx hash stays bound to its request this long, so it can't settle a second one. */
const TX_KEEP_MS = 24 * 60 * 60_000
const MAX_TX_TRACKED = 200_000
/**
 * A card's tap proofs (NTAG 424 DNA SUN) are remembered this long. Each tap's
 * proof is new, so one seen before is a copy; the owner's phone also refuses
 * it by the counter, this just stops it here first.
 */
const SUN_KEEP_MS = 30 * 24 * 60 * 60_000
const MAX_SUN_TRACKED = 500_000
/** How long a card's "needs a tap proof" flag is trusted before reading it again. */
const PROFILE_CACHE_MS = 30_000
/** Base64 of a 64-byte ed25519 signature is 88 characters. */
const MAX_SIGNATURE_LEN = 128

export class RelayError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

/**
 * Exactly the fields the merchant's signature covers, copied out of whatever
 * the caller sent, so nothing unsigned is stored or forwarded to an owner.
 * Returns null when the shape is wrong (verifyPaymentRequest says why).
 */
export function cleanSignedRequest(raw: unknown): SignedPaymentRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const { request: r, signature } = raw as { request?: Record<string, unknown>; signature?: unknown }
  if (!r || typeof r !== 'object' || typeof signature !== 'string' || signature.length > MAX_SIGNATURE_LEN) return null
  const request = {
    v: r.v, network: r.network, deviceHash: r.deviceHash, merchant: r.merchant, asset: r.asset, amount: r.amount,
    nonce: r.nonce, createdAt: r.createdAt, expiresAt: r.expiresAt,
  } as NoirPaymentRequest
  if (r.label !== undefined) request.label = r.label as string
  if (r.sun !== undefined) {
    const sun = r.sun as Record<string, unknown> | null
    if (!sun || typeof sun !== 'object') return null
    request.sun = { picc: sun.picc as string, cmac: sun.cmac as string }
  }
  return { request, signature }
}

export class PaymentRelay {
  private entries = new Map<string, RelayEntry>()
  private nonces = new Map<string, string>() // request nonce → entry id
  private pendingByDevice = new Map<string, Set<string>>()
  private pendingByPair = new Map<string, Set<string>>() // `${merchant}|${deviceHash}`
  private paidTx = new Map<string, { id: string; at: number }>()
  private signers = new Map<string, { keys: string[]; at: number }>()
  private readonly replays: ReplayCache
  private readonly sunSeen: ReplayCache
  private sunRequired = new Map<string, { sun: boolean; at: number }>()
  private lastSweep = 0

  constructor(private readonly opts: {
    networkPassphrase: string
    /** The card's owner and agent keys, from the contracts. Empty when the card isn't registered. */
    getDeviceSigners: (deviceHash: string) => Promise<string[]>
    /**
     * True when device_registry marks the card as proving every tap (NTAG 424
     * DNA SUN). Such a card's requests must carry the tap proof. Optional: the
     * owner's phone enforces this too, with the card keys this relay never has.
     */
    requiresSun?: (deviceHash: string) => Promise<boolean>
    now?: () => number
  }) {
    this.replays = new ReplayCache(2 * AUTH_WINDOW_SEC * 1000, 200_000, () => this.now())
    this.sunSeen = new ReplayCache(SUN_KEEP_MS, MAX_SUN_TRACKED, () => this.now())
  }

  private now() { return this.opts.now?.() ?? Date.now() }

  /** Marks expired requests and drops old ones. A full pass, at most once a second. */
  private sweep() {
    const now = this.now()
    if (now - this.lastSweep < 1000 && this.entries.size < MAX_ENTRIES) return
    this.lastSweep = now
    for (const e of this.entries.values()) {
      this.refresh(e, now)
      if (now > e.signed.request.expiresAt * 1000 + KEEP_AFTER_EXPIRY_MS) this.drop(e)
    }
    for (const [h, t] of this.paidTx) {
      if (now - t.at < TX_KEEP_MS) break
      this.paidTx.delete(h)
    }
  }

  /** Lazily expires one entry. */
  private refresh(e: RelayEntry, now = this.now()) {
    if (e.status === 'pending' && now > e.signed.request.expiresAt * 1000) {
      e.status = 'expired'
      this.unpend(e)
    }
  }

  private pairKey(r: NoirPaymentRequest) { return `${r.merchant}|${r.deviceHash}` }

  private unpend(e: RelayEntry) {
    const r = e.signed.request
    for (const [map, k] of [[this.pendingByDevice, r.deviceHash], [this.pendingByPair, this.pairKey(r)]] as const) {
      const set = map.get(k)
      set?.delete(e.id)
      if (set && set.size === 0) map.delete(k)
    }
  }

  private drop(e: RelayEntry) {
    this.unpend(e)
    this.entries.delete(e.id)
    if (this.nonces.get(e.signed.request.nonce) === e.id) this.nonces.delete(e.signed.request.nonce)
  }

  /** Open requests in one index set, expiring any that ran out. */
  private openIn(set: Set<string> | undefined): RelayEntry[] {
    const out: RelayEntry[] = []
    for (const id of [...(set ?? [])]) {
      const e = this.entries.get(id)
      if (!e) { set!.delete(id); continue }
      this.refresh(e)
      if (e.status === 'pending') out.push(e)
    }
    return out
  }

  /**
   * A merchant's signed request. Refused unless it verifies and isn't already
   * here; for a card that proves its taps, unless it carries a tap proof this
   * relay hasn't seen before.
   */
  async submit(raw: unknown): Promise<{ id: string; expiresAt: number }> {
    this.sweep()
    // Only the signed fields are kept; extra keys never reach storage or an owner.
    const signed = cleanSignedRequest(raw)
    if (!signed) throw new RelayError(400, 'request_invalid', 'Payment request refused: invalid')
    const rawPin = (raw as { pin?: unknown }).pin
    const pin = rawPin === undefined ? undefined : cleanSealedPin(rawPin)
    if (pin === null) throw new RelayError(400, 'request_invalid', 'Payment request refused: invalid PIN field')
    const check = verifyPaymentRequest(signed, {
      networkPassphrase: this.opts.networkPassphrase,
      now: this.now(),
      seenNonce: (n) => this.nonces.has(n),
    })
    if (!check.ok) throw new RelayError(400, `request_${check.reason}`, `Payment request refused: ${check.reason}`)
    const r = signed.request
    if (this.openIn(this.pendingByDevice.get(r.deviceHash)).length >= MAX_PENDING_PER_DEVICE) {
      throw new RelayError(429, 'too_many_requests', 'Too many open requests for this card')
    }
    if (this.openIn(this.pendingByPair.get(this.pairKey(r))).length >= MAX_PENDING_PER_MERCHANT_DEVICE) {
      throw new RelayError(429, 'too_many_requests', 'This shop already has open requests for this card')
    }
    if (this.entries.size >= MAX_ENTRIES) throw new RelayError(503, 'relay_full', 'Relay is busy; try again shortly')
    if (!r.sun && await this.needsSun(r.deviceHash)) {
      throw new RelayError(400, 'sun_required', 'This card proves every tap (NTAG 424 DNA). Tap it again so the request carries its proof')
    }
    if (r.sun) {
      // The proof is MACed per tap, so the same bytes twice means a copied tap.
      const seen = this.sunSeen.claim(`${r.deviceHash}|${r.sun.picc.toLowerCase()}|${r.sun.cmac.toLowerCase()}`)
      if (seen === 'replay') throw new RelayError(409, 'sun_replayed', 'This tap was already used. Tap the card again')
      if (seen === 'full') throw new RelayError(503, 'relay_full', 'Relay is busy; try again shortly')
    }
    // A request may have expired or filled up while we awaited the registry.
    if (this.nonces.has(r.nonce)) throw new RelayError(400, 'request_replayed', 'Payment request refused: replayed')
    const id = randomBytes(16).toString('hex')
    this.entries.set(id, { id, signed, ...(pin ? { pin } : {}), status: 'pending', receivedAt: this.now() })
    this.nonces.set(r.nonce, id)
    for (const [map, k] of [[this.pendingByDevice, r.deviceHash], [this.pendingByPair, this.pairKey(r)]] as const) {
      const set = map.get(k) ?? new Set<string>()
      set.add(id)
      map.set(k, set)
    }
    return { id, expiresAt: r.expiresAt }
  }

  /** The merchant checks how its request went. Ids are 128 random bits. */
  status(id: string): { id: string; status: RelayStatus; txHash?: string; reason?: string; expiresAt: number } {
    this.sweep()
    const e = this.entries.get(id)
    if (!e) throw new RelayError(404, 'not_found', 'No such request (it may have expired)')
    this.refresh(e)
    return { id, status: e.status, txHash: e.txHash, reason: e.reason, expiresAt: e.signed.request.expiresAt }
  }

  /** The owner's phone collects open requests for one of its cards. */
  async pendingFor(deviceHash: string, auth: OwnerAuth): Promise<{ id: string; signed: SignedPaymentRequest; pin?: SealedPin }[]> {
    const hash = normalizeDeviceHash(deviceHash)
    await this.requireOwner(hash, 'poll', hash, auth)
    this.sweep()
    return this.openIn(this.pendingByDevice.get(hash)).map((e) => ({ id: e.id, signed: e.signed, ...(e.pin ? { pin: e.pin } : {}) }))
  }

  /** The owner's phone says what it did: paid (with the tx hash) or declined. */
  async report(id: string, result: { status: 'paid'; txHash: string } | { status: 'declined'; reason?: string }, auth: OwnerAuth) {
    this.sweep()
    const e = this.entries.get(id)
    if (!e) throw new RelayError(404, 'not_found', 'No such request (it may have expired)')
    await this.requireOwner(e.signed.request.deviceHash, 'result', id, auth)
    this.refresh(e)
    if (e.status !== 'pending') throw new RelayError(409, 'already_settled', `Request is already ${e.status}`)
    if (result.status === 'paid') {
      if (!/^[0-9a-f]{64}$/.test(result.txHash)) throw new RelayError(400, 'invalid_request', 'txHash must be 64 hex characters')
      // One transaction pays one request. (The merchant's phone also checks the
      // transaction itself on-chain before it shows the payment.)
      const prior = this.paidTx.get(result.txHash)
      if (prior && prior.id !== id) throw new RelayError(409, 'tx_already_used', 'That transaction already settled another request')
      if (this.paidTx.size >= MAX_TX_TRACKED) {
        const oldest = this.paidTx.keys().next().value
        if (oldest !== undefined) this.paidTx.delete(oldest)
      }
      this.paidTx.set(result.txHash, { id, at: this.now() })
      e.status = 'paid'
      e.txHash = result.txHash
    } else {
      e.status = 'declined'
      e.reason = (result.reason ?? 'declined').slice(0, 120)
    }
    this.unpend(e)
    return { id, status: e.status }
  }

  private async requireOwner(deviceHash: string, action: 'poll' | 'result', subject: string, auth: OwnerAuth) {
    const nowSec = Math.floor(this.now() / 1000)
    if (!auth.owner || !Number.isInteger(auth.ts) || Math.abs(nowSec - auth.ts) > AUTH_WINDOW_SEC) {
      throw new RelayError(401, 'unauthorized', 'Sign the request with the card owner’s or agent’s key (X-Noir-Owner, X-Noir-Timestamp, X-Noir-Signature)')
    }
    if (!verifyStellarSignature(auth.owner, relayAuthBytes(action, subject, auth.ts), auth.signature)) throw new RelayError(401, 'unauthorized', 'Owner signature does not verify')
    // Each signed poll/answer is good once. (ed25519 is deterministic: sign a
    // fresh timestamp for every call.)
    const replayKey = `${action}:${auth.owner}:${auth.signature}`
    const seen = this.replays.claim(replayKey)
    if (seen === 'replay') throw new RelayError(401, 'replayed', 'This signature was already used; sign the request again')
    if (seen === 'full') throw new RelayError(503, 'relay_full', 'Relay is busy; try again shortly')
    let signers: string[]
    try {
      signers = await this.signersOf(deviceHash)
    } catch (err) {
      this.replays.release(replayKey) // upstream hiccup: let the same signed call retry
      throw err
    }
    if (!signers.includes(auth.owner)) {
      throw new RelayError(403, 'not_owner', 'Only the card’s owner (or its agent) can see or answer its requests')
    }
  }

  private async needsSun(deviceHash: string): Promise<boolean> {
    if (!this.opts.requiresSun) return false
    const hit = this.sunRequired.get(deviceHash)
    if (hit && this.now() - hit.at < PROFILE_CACHE_MS) return hit.sun
    let sun: boolean
    try {
      sun = await this.opts.requiresSun(deviceHash)
    } catch {
      // Fail closed: without the registry we can't tell whether a proof is due.
      throw new RelayError(503, 'registry_unavailable', 'Couldn’t read the card’s registration; try again shortly')
    }
    if (this.sunRequired.size >= MAX_SIGNER_CACHE) this.sunRequired.clear()
    this.sunRequired.set(deviceHash, { sun, at: this.now() })
    return sun
  }

  private async signersOf(deviceHash: string): Promise<string[]> {
    const hit = this.signers.get(deviceHash)
    if (hit && this.now() - hit.at < SIGNER_CACHE_MS) return hit.keys
    const keys = await this.opts.getDeviceSigners(deviceHash)
    this.signers.delete(deviceHash)
    // An unregistered card isn't cached: it may be registered a moment later.
    if (keys.length > 0) {
      if (this.signers.size >= MAX_SIGNER_CACHE) {
        const oldest = this.signers.keys().next().value
        if (oldest !== undefined) this.signers.delete(oldest)
      }
      this.signers.set(deviceHash, { keys, at: this.now() })
    }
    return keys
  }
}

export interface OwnerAuth { owner: string; ts: number; signature: string }

export function ownerAuthFrom(headers: Record<string, string | string[] | undefined>): OwnerAuth {
  const h = (k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] : v ?? '' }
  return { owner: h('x-noir-owner'), ts: Number(h('x-noir-timestamp')), signature: h('x-noir-signature') }
}
