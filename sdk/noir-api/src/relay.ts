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
  normalizeDeviceHash, relayAuthBytes, verifyPaymentRequest, verifyStellarSignature, type SignedPaymentRequest,
} from '@noirx402/agent-sdk'

export type RelayStatus = 'pending' | 'paid' | 'declined' | 'expired'

export interface RelayEntry {
  id: string
  signed: SignedPaymentRequest
  status: RelayStatus
  txHash?: string
  reason?: string
  receivedAt: number
}

const OWNER_CACHE_MS = 5 * 60_000
const AUTH_WINDOW_SEC = 60
const KEEP_AFTER_EXPIRY_MS = 2 * 60_000
const MAX_PENDING_PER_DEVICE = 20
const MAX_ENTRIES = 50_000

export class RelayError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export class PaymentRelay {
  private entries = new Map<string, RelayEntry>()
  private signers = new Map<string, { keys: string[]; at: number }>()

  constructor(private readonly opts: {
    networkPassphrase: string
    /** The card's owner and agent keys, from the contracts. Empty when the card isn't registered. */
    getDeviceSigners: (deviceHash: string) => Promise<string[]>
    now?: () => number
  }) {}

  private now() { return this.opts.now?.() ?? Date.now() }

  private sweep() {
    const now = this.now()
    for (const [id, e] of this.entries) {
      const expiryMs = e.signed.request.expiresAt * 1000
      if (e.status === 'pending' && now > expiryMs) e.status = 'expired'
      if (now > expiryMs + KEEP_AFTER_EXPIRY_MS) this.entries.delete(id)
    }
  }

  /** A merchant's signed request. Refused unless it verifies and isn't already here. */
  submit(signed: SignedPaymentRequest): { id: string; expiresAt: number } {
    this.sweep()
    const check = verifyPaymentRequest(signed, {
      networkPassphrase: this.opts.networkPassphrase,
      now: this.now(),
      seenNonce: (n) => [...this.entries.values()].some((e) => e.signed.request.nonce === n),
    })
    if (!check.ok) throw new RelayError(400, `request_${check.reason}`, `Payment request refused: ${check.reason}`)
    const hash = signed.request.deviceHash
    const pending = [...this.entries.values()].filter((e) => e.status === 'pending' && e.signed.request.deviceHash === hash)
    if (pending.length >= MAX_PENDING_PER_DEVICE) throw new RelayError(429, 'too_many_requests', 'Too many open requests for this card')
    if (this.entries.size >= MAX_ENTRIES) throw new RelayError(503, 'relay_full', 'Relay is busy; try again shortly')
    const id = randomBytes(16).toString('hex')
    this.entries.set(id, { id, signed, status: 'pending', receivedAt: this.now() })
    return { id, expiresAt: signed.request.expiresAt }
  }

  /** The merchant checks how its request went. Ids are 128 random bits. */
  status(id: string): { id: string; status: RelayStatus; txHash?: string; reason?: string; expiresAt: number } {
    this.sweep()
    const e = this.entries.get(id)
    if (!e) throw new RelayError(404, 'not_found', 'No such request (it may have expired)')
    return { id, status: e.status, txHash: e.txHash, reason: e.reason, expiresAt: e.signed.request.expiresAt }
  }

  /** The owner's phone collects open requests for one of its cards. */
  async pendingFor(deviceHash: string, auth: OwnerAuth): Promise<{ id: string; signed: SignedPaymentRequest }[]> {
    const hash = normalizeDeviceHash(deviceHash)
    await this.requireOwner(hash, 'poll', hash, auth)
    this.sweep()
    return [...this.entries.values()]
      .filter((e) => e.status === 'pending' && e.signed.request.deviceHash === hash)
      .map((e) => ({ id: e.id, signed: e.signed }))
  }

  /** The owner's phone says what it did: paid (with the tx hash) or declined. */
  async report(id: string, result: { status: 'paid'; txHash: string } | { status: 'declined'; reason?: string }, auth: OwnerAuth) {
    this.sweep()
    const e = this.entries.get(id)
    if (!e) throw new RelayError(404, 'not_found', 'No such request (it may have expired)')
    await this.requireOwner(e.signed.request.deviceHash, 'result', id, auth)
    if (e.status !== 'pending') throw new RelayError(409, 'already_settled', `Request is already ${e.status}`)
    if (result.status === 'paid') {
      if (!/^[0-9a-f]{64}$/.test(result.txHash)) throw new RelayError(400, 'invalid_request', 'txHash must be 64 hex characters')
      e.status = 'paid'
      e.txHash = result.txHash
    } else {
      e.status = 'declined'
      e.reason = (result.reason ?? 'declined').slice(0, 120)
    }
    return { id, status: e.status }
  }

  private async requireOwner(deviceHash: string, action: 'poll' | 'result', subject: string, auth: OwnerAuth) {
    const nowSec = Math.floor(this.now() / 1000)
    if (!auth.owner || !Number.isInteger(auth.ts) || Math.abs(nowSec - auth.ts) > AUTH_WINDOW_SEC) {
      throw new RelayError(401, 'unauthorized', 'Sign the request with the card owner’s or agent’s key (X-Noir-Owner, X-Noir-Timestamp, X-Noir-Signature)')
    }
    if (!verifyStellarSignature(auth.owner, relayAuthBytes(action, subject, auth.ts), auth.signature)) throw new RelayError(401, 'unauthorized', 'Owner signature does not verify')
    if (!(await this.signersOf(deviceHash)).includes(auth.owner)) {
      throw new RelayError(403, 'not_owner', 'Only the card’s owner (or its agent) can see or answer its requests')
    }
  }

  private async signersOf(deviceHash: string): Promise<string[]> {
    const hit = this.signers.get(deviceHash)
    if (hit && this.now() - hit.at < OWNER_CACHE_MS) return hit.keys
    const keys = await this.opts.getDeviceSigners(deviceHash)
    this.signers.set(deviceHash, { keys, at: this.now() })
    return keys
  }
}

export interface OwnerAuth { owner: string; ts: number; signature: string }

export function ownerAuthFrom(headers: Record<string, string | string[] | undefined>): OwnerAuth {
  const h = (k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] : v ?? '' }
  return { owner: h('x-noir-owner'), ts: Number(h('x-noir-timestamp')), signature: h('x-noir-signature') }
}
