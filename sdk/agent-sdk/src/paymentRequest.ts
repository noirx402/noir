/**
 * Tap payment requests: how a merchant's phone asks a card owner's phone to
 * pay, without Noir ever holding a key.
 *
 *   merchant phone ──signed request──▶ relay ──▶ owner's phone
 *   owner's phone verifies, applies its own limits, then signs
 *   payment_escrow.authorize with the card's agent key.
 *
 * The relay only stores and forwards. It cannot pay (no keys), cannot change
 * a request (the merchant's signature covers every field), and cannot replay
 * one (each request has a nonce and a short expiry, and the owner's phone
 * refuses a nonce it has already signed). The contract adds its own
 * per-(device, agent) nonce, so a replayed transaction fails on-chain too.
 */
import { Keypair, StrKey, hash } from '@stellar/stellar-sdk'
import { normalizeDeviceHash } from './hash.js'
import { toHex } from './bytes.js'
import type { NoirAgentPolicy, PaymentRefusal } from './client.js'

/** A request is good for this long after the merchant creates it. */
export const REQUEST_TTL_SEC = 60
/** Clock skew tolerated between the two phones. */
export const CLOCK_SKEW_SEC = 30
const MAX_LABEL = 64

/** One tap: "card `deviceHash`, pay `merchant` `amount` of `asset`". */
export interface NoirPaymentRequest {
  v: 1
  /** Network passphrase, so a Testnet request can't be paid on Mainnet. */
  network: string
  /** sha256(card UID), 64 hex chars. */
  deviceHash: string
  /** Who gets paid: also the key that signs the request. */
  merchant: string
  /** Token contract (C…) to pay in. */
  asset: string
  /** Amount in the asset's smallest unit (stroops for XLM), as a decimal string. */
  amount: string
  /** 128 random bits, hex. The owner's phone signs each nonce at most once. */
  nonce: string
  /** Unix seconds. */
  createdAt: number
  /** Unix seconds; at most REQUEST_TTL_SEC after createdAt. */
  expiresAt: number
  /** Shop name shown to the owner, up to 64 characters. */
  label?: string
  /** NTAG 424 DNA tap proof (SUN message) read from the card, hex. */
  sun?: { picc: string; cmac: string }
}

export interface SignedPaymentRequest {
  request: NoirPaymentRequest
  /** The merchant's ed25519 signature over `paymentRequestBytes(request)`, base64. */
  signature: string
}

export type RequestRejection =
  | 'invalid' | 'wrong_network' | 'bad_signature' | 'expired' | 'not_yet_valid' | 'too_long' | 'replayed'

export type RequestCheck = { ok: true } | { ok: false; reason: RequestRejection }

/** The exact bytes the merchant signs: fixed field order, one per line. */
export function paymentRequestBytes(r: NoirPaymentRequest): Uint8Array {
  const lines = [
    'noir-payment-request:v1', r.network, r.deviceHash, r.merchant, r.asset, r.amount, r.nonce,
    String(r.createdAt), String(r.expiresAt), r.label ?? '', r.sun ? `${r.sun.picc}:${r.sun.cmac}` : '',
  ]
  return new TextEncoder().encode(lines.join('\n'))
}

const toB64 = (b: Uint8Array) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s) }
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
// stellar-sdk types these as Buffer, but the ed25519 code takes any Uint8Array.
type Bin = Parameters<Keypair['sign']>[0]

function randomNonce(): string {
  const b = new Uint8Array(16)
  globalThis.crypto.getRandomValues(b)
  return toHex(b)
}

/** A new request from the merchant's side; sign it with `signPaymentRequest`. */
export function createPaymentRequest(p: {
  network: string; deviceHash: string; merchant: string; asset: string; amount: bigint
  label?: string; sun?: { picc: string; cmac: string }; now?: number; ttlSec?: number
}): NoirPaymentRequest {
  if (p.amount <= 0n) throw new Error('Amount must be more than zero.')
  const now = Math.floor((p.now ?? Date.now()) / 1000)
  const ttl = Math.min(p.ttlSec ?? REQUEST_TTL_SEC, REQUEST_TTL_SEC)
  const req: NoirPaymentRequest = {
    v: 1, network: p.network, deviceHash: normalizeDeviceHash(p.deviceHash), merchant: p.merchant, asset: p.asset,
    amount: p.amount.toString(), nonce: randomNonce(), createdAt: now, expiresAt: now + ttl,
  }
  if (p.label) req.label = p.label.slice(0, MAX_LABEL)
  if (p.sun) req.sun = { picc: p.sun.picc.toLowerCase(), cmac: p.sun.cmac.toLowerCase() }
  return req
}

/** Signs with the merchant's own key, which must be `request.merchant`. */
export function signPaymentRequest(request: NoirPaymentRequest, merchantSecret: string): SignedPaymentRequest {
  const kp = Keypair.fromSecret(merchantSecret)
  if (kp.publicKey() !== request.merchant) throw new Error('Only the merchant being paid can sign the request.')
  return { request, signature: toB64(new Uint8Array(kp.sign(paymentRequestBytes(request) as Bin))) }
}

/** `test()` turns its argument into text, so the types are checked first. An amount may also be a plain number. */
function wellFormed(r: NoirPaymentRequest): boolean {
  return r?.v === 1
    && typeof r.deviceHash === 'string' && typeof r.nonce === 'string' && typeof r.amount !== 'object'
    && /^[0-9a-f]{64}$/.test(r.deviceHash)
    && StrKey.isValidEd25519PublicKey(r.merchant)
    && StrKey.isValidContract(r.asset)
    && /^[1-9]\d{0,37}$/.test(r.amount)
    && /^[0-9a-f]{32}$/.test(r.nonce)
    && Number.isInteger(r.createdAt) && Number.isInteger(r.expiresAt)
    && (r.label === undefined || (typeof r.label === 'string' && r.label.length <= MAX_LABEL))
    && (r.sun === undefined || (typeof r.sun?.picc === 'string' && typeof r.sun.cmac === 'string'
      && /^[0-9a-f]{32}$/.test(r.sun.picc) && /^[0-9a-f]{16}$/.test(r.sun.cmac)))
}

/**
 * Everything the owner's phone (and the relay) checks before acting:
 * well-formed, this network, signed by the merchant it pays, not expired,
 * and (owner only) a nonce it hasn't signed before.
 */
export function verifyPaymentRequest(
  signed: SignedPaymentRequest,
  opts: { networkPassphrase: string; now?: number; seenNonce?: (nonce: string) => boolean },
): RequestCheck {
  const r = signed?.request
  if (!r || !wellFormed(r) || typeof signed.signature !== 'string') return { ok: false, reason: 'invalid' }
  if (r.network !== opts.networkPassphrase) return { ok: false, reason: 'wrong_network' }
  let good = false
  try {
    good = Keypair.fromPublicKey(r.merchant).verify(paymentRequestBytes(r) as Bin, fromB64(signed.signature) as Bin)
  } catch { good = false }
  if (!good) return { ok: false, reason: 'bad_signature' }
  const now = Math.floor((opts.now ?? Date.now()) / 1000)
  if (r.expiresAt - r.createdAt > REQUEST_TTL_SEC || r.expiresAt < r.createdAt) return { ok: false, reason: 'too_long' }
  if (r.createdAt > now + CLOCK_SKEW_SEC) return { ok: false, reason: 'not_yet_valid' }
  if (now > r.expiresAt) return { ok: false, reason: 'expired' }
  if (opts.seenNonce?.(r.nonce)) return { ok: false, reason: 'replayed' }
  return { ok: true }
}

export type PaymentDecision =
  | { action: 'auto' }
  | { action: 'confirm' }
  | { action: 'refuse'; reason: PaymentRefusal | 'escrow_is_merchant' }

/**
 * What the owner's phone does with a verified request (issue #G). Anything
 * the contract would refuse is refused here first, so the owner is never
 * asked to approve a payment that can't go through. Within the policy:
 * at or under the card's auto-approve amount it pays without asking,
 * above it the owner confirms.
 *
 * Auto-approve needs `freshTap: true`: the tap's NTAG 424 SUN proof was
 * verified (verifySun) and its counter moved forward. A plain card sends the
 * same ID on every tap, so a request that only names the card could come
 * from anyone who read it once; without a fresh proof the owner is asked.
 *
 * Pass `knownPayee` to have the owner asked about a payee they haven't approved.
 */
export function decidePaymentRequest(p: {
  request: NoirPaymentRequest
  /** The card's agent key on this phone. */
  agent: string
  policy: NoirAgentPolicy | null
  /** From getPeriodRemaining: null when the policy has no period cap. */
  periodRemaining: bigint | null
  escrowBalance: bigint
  /** Owner's setting per card; `0n` = always ask. */
  autoApproveCap: bigint
  /** The tap carried an NTAG 424 SUN proof that verified as new. Default false. */
  freshTap?: boolean
  /** Whether the owner approved `request.merchant` before. `false` = ask the owner. Left out, it isn't considered. */
  knownPayee?: boolean
  now?: Date
}): PaymentDecision {
  const amount = BigInt(p.request.amount)
  const pol = p.policy
  const now = p.now ?? new Date()
  if (!pol) return { action: 'refuse', reason: 'no_agent' }
  if (pol.agent !== p.agent) return { action: 'refuse', reason: 'wrong_agent' }
  if (pol.asset !== p.request.asset) return { action: 'refuse', reason: 'wrong_asset' }
  if (amount <= 0n) return { action: 'refuse', reason: 'invalid_amount' }
  if (pol.maxAmount !== 0n && amount > pol.maxAmount) return { action: 'refuse', reason: 'over_limit' }
  if (pol.expiresAt && now > pol.expiresAt) return { action: 'refuse', reason: 'expired' }
  if (p.periodRemaining !== null && amount > p.periodRemaining) return { action: 'refuse', reason: 'over_period_cap' }
  if (amount > p.escrowBalance) return { action: 'refuse', reason: 'insufficient_escrow' }
  if (p.knownPayee !== undefined && !p.knownPayee) return { action: 'confirm' }
  return p.freshTap === true && amount <= p.autoApproveCap ? { action: 'auto' } : { action: 'confirm' }
}

/**
 * A nonce for payment_escrow.authorize that is always above the last one
 * this phone used for the agent. The contract rejects anything not above
 * the last on-chain nonce, so a replayed transaction fails there too.
 */
export function nextAuthorizeNonce(lastUsed: bigint | null, now: number = Date.now()): bigint {
  const t = BigInt(now)
  return lastUsed !== null && lastUsed >= t ? lastUsed + 1n : t
}

// ── Relay authentication ───────────────────────────────────────────────────
// The relay takes no API key. A card owner proves who they are by signing
// `noir-relay:<action>\n<subject>\n<unix seconds>` with their wallet key; the
// relay checks the signer owns the card in device_registry.

/** poll/result: the payment-request relay. gaian: wallet-signed calls to the gateway's Gaian routes. */
export type RelayAction = 'poll' | 'result' | 'gaian'

/**
 * The subject a wallet signs for one gateway request: method, path and the
 * SHA-256 of the exact body, so a captured signature can't be reused for a
 * different request.
 */
export function requestAuthSubject(method: string, path: string, body: string): string {
  const digest = toHex(hash(new TextEncoder().encode(body) as Bin) as Uint8Array)
  return `${method.toUpperCase()} ${path} ${digest}`
}

export function relayAuthBytes(action: RelayAction, subject: string, ts: number): Uint8Array {
  return new TextEncoder().encode(`noir-relay:${action}\n${subject}\n${ts}`)
}

/** Headers the owner's phone sends to poll a card's requests or answer one. */
export function relayAuthHeaders(ownerSecret: string, action: RelayAction, subject: string, now: number = Date.now()): Record<string, string> {
  const kp = Keypair.fromSecret(ownerSecret)
  const ts = Math.floor(now / 1000)
  return {
    'X-Noir-Owner': kp.publicKey(),
    'X-Noir-Timestamp': String(ts),
    'X-Noir-Signature': toB64(new Uint8Array(kp.sign(relayAuthBytes(action, subject, ts) as Bin))),
  }
}

/** True when `signatureB64` is `publicKey`'s ed25519 signature over `data`. */
export function verifyStellarSignature(publicKey: string, data: Uint8Array, signatureB64: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(publicKey) && Keypair.fromPublicKey(publicKey).verify(data as Bin, fromB64(signatureB64) as Bin)
  } catch {
    return false
  }
}
