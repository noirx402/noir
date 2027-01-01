/**
 * Card PIN: a tap is paid only with the card's PIN, like a debit card at a
 * shop's terminal. Here the terminal is the phone the card is tapped on, and
 * the card's bank is its owner's phone.
 *
 *   phone the card is tapped on: the cardholder types the PIN. It is sealed
 *     to the card's agent key (public, read from agent_registry) and bound to
 *     the exact signed payment request, then sent through the relay.
 *   owner's phone: opens it with the agent key, checks it against a salted
 *     argon2id hash kept only on that phone, and pays at once when it matches.
 *     PIN_TRIES wrong PINs in a row lock the card until its owner sets a new one.
 *
 * Neither the relay nor anyone who reads the card sees the PIN. A sealed PIN
 * opens only together with the request it was made for (the request's signed
 * bytes are the cipher's associated data), so it can't be moved to another
 * payment or payee. Anyone can still send guesses, one per request, which is
 * what the lockout is for.
 *
 * Sealing: X25519 (ephemeral key, agent key converted from ed25519),
 * HKDF-SHA256, XChaCha20-Poly1305. The PIN is padded to PIN_MAX digits so the
 * ciphertext doesn't show its length.
 */
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

export const PIN_MIN = 4
export const PIN_MAX = 6
/** Wrong PINs in a row before the card locks. */
export const PIN_TRIES = 3

const INFO = new TextEncoder().encode('noir-card-pin:v1')

/** A PIN sealed for one card and one payment request. Hex fields. */
export interface SealedPin {
  v: 1
  /** Ephemeral X25519 public key, 32 bytes. */
  epk: string
  /** XChaCha20 nonce, 24 bytes. */
  nonce: string
  /** PIN_MAX bytes of padded PIN plus the 16-byte tag. */
  ct: string
}

/** Why a PIN can't be used, or null when it's fine. */
export function pinProblem(pin: string): string | null {
  if (!/^\d+$/.test(pin)) return 'Use digits only'
  if (pin.length < PIN_MIN || pin.length > PIN_MAX) return `Use ${PIN_MIN} to ${PIN_MAX} digits`
  return null
}

const SEALED_LEN = PIN_MAX + 16

/** Shape check for a sealed PIN from the network. */
export function isSealedPin(x: unknown): x is SealedPin {
  const s = x as SealedPin
  return !!s && typeof s === 'object' && s.v === 1
    && typeof s.epk === 'string' && /^[0-9a-f]{64}$/.test(s.epk)
    && typeof s.nonce === 'string' && /^[0-9a-f]{48}$/.test(s.nonce)
    && typeof s.ct === 'string' && s.ct.length === SEALED_LEN * 2 && /^[0-9a-f]+$/.test(s.ct)
}

function key(shared: Uint8Array, epk: Uint8Array, recipient: Uint8Array): Uint8Array {
  const salt = new Uint8Array(64)
  salt.set(epk, 0)
  salt.set(recipient, 32)
  return hkdf(sha256, shared, salt, INFO, 32)
}

/**
 * Seals `pin` to the card's agent key (G…), for the request whose signed
 * bytes are `requestBytes` (paymentRequestBytes of the request).
 */
export function sealPin(pin: string, agentPublicKey: string, requestBytes: Uint8Array): SealedPin {
  const problem = pinProblem(pin)
  if (problem) throw new Error(problem)
  const recipient = ed25519.utils.toMontgomery(StrKey.decodeEd25519PublicKey(agentPublicKey))
  const eph = x25519.utils.randomSecretKey()
  const epk = x25519.getPublicKey(eph)
  const shared = x25519.getSharedSecret(eph, recipient)
  const nonce = randomBytes(24)
  const padded = new Uint8Array(PIN_MAX) // zero bytes after the digits
  padded.set(new TextEncoder().encode(pin))
  const ct = xchacha20poly1305(key(shared, epk, recipient), nonce, requestBytes).encrypt(padded)
  return { v: 1, epk: bytesToHex(epk), nonce: bytesToHex(nonce), ct: bytesToHex(ct) }
}

/**
 * Opens a sealed PIN with the card's agent secret (S…). Null when it wasn't
 * sealed to this card, was changed on the way, or belongs to another request.
 */
export function openPin(sealed: unknown, agentSecret: string, requestBytes: Uint8Array): string | null {
  if (!isSealedPin(sealed)) return null
  try {
    const seed = Keypair.fromSecret(agentSecret).rawSecretKey()
    const priv = ed25519.utils.toMontgomerySecret(new Uint8Array(seed))
    const recipient = x25519.getPublicKey(priv)
    const epk = hexToBytes(sealed.epk)
    const shared = x25519.getSharedSecret(priv, epk)
    const padded = xchacha20poly1305(key(shared, epk, recipient), hexToBytes(sealed.nonce), requestBytes).decrypt(hexToBytes(sealed.ct))
    const end = padded.indexOf(0)
    const pin = new TextDecoder().decode(end === -1 ? padded : padded.subarray(0, end))
    return pinProblem(pin) ? null : pin
  } catch {
    return null
  }
}

// ── Owner's phone: the PIN on record ─────────────────────────────────────────

/** Same argon2id settings as the wallet password. */
const ARGON2 = { t: 2, m: 19456, p: 1, dkLen: 32 } as const

export interface CardPinRecord {
  v: 1
  salt: string
  hash: string
  /** Wrong PINs in a row. */
  failures: number
  /** PIN_TRIES wrong in a row: every tap is refused until a new PIN is set. */
  locked: boolean
}

/** Where records live: secure storage in the app, a map in tests. */
export interface PinStore {
  get: (deviceHash: string) => Promise<string | null>
  set: (deviceHash: string, value: string) => Promise<void>
  remove: (deviceHash: string) => Promise<void>
}

export type PinCheck =
  | { ok: true }
  | { ok: false; reason: 'no_pin' }
  | { ok: false; reason: 'locked' }
  | { ok: false; reason: 'wrong'; triesLeft: number; nowLocked: boolean }

export interface PinStatus { set: boolean; locked: boolean; triesLeft: number }

function parse(raw: string | null): CardPinRecord | null {
  if (!raw) return null
  try {
    const r = JSON.parse(raw) as CardPinRecord
    return r?.v === 1 && typeof r.salt === 'string' && typeof r.hash === 'string' ? r : null
  } catch { return null }
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

const derive = async (pin: string, salt: Uint8Array) => bytesToHex(await argon2idAsync(pin, salt, ARGON2))

export function cardPins(store: PinStore) {
  // One check at a time per card, so two guesses can't both read the same failure count.
  const queue = new Map<string, Promise<unknown>>()
  const serial = <T>(hash: string, fn: () => Promise<T>): Promise<T> => {
    const run = (queue.get(hash) ?? Promise.resolve()).catch(() => {}).then(fn)
    queue.set(hash, run)
    return run
  }

  return {
    /** Sets (or replaces) the card's PIN; clears failures and any lock. */
    set: (hash: string, pin: string) => serial(hash, async () => {
      const problem = pinProblem(pin)
      if (problem) throw new Error(problem)
      const salt = randomBytes(16)
      const rec: CardPinRecord = { v: 1, salt: bytesToHex(salt), hash: await derive(pin, salt), failures: 0, locked: false }
      await store.set(hash, JSON.stringify(rec))
    }),

    status: async (hash: string): Promise<PinStatus> => {
      const r = parse(await store.get(hash))
      return r ? { set: true, locked: r.locked, triesLeft: Math.max(0, PIN_TRIES - r.failures) } : { set: false, locked: false, triesLeft: PIN_TRIES }
    },

    /** Checks a PIN typed for a tap, counting wrong ones. */
    check: (hash: string, pin: string) => serial(hash, async (): Promise<PinCheck> => {
      const r = parse(await store.get(hash))
      if (!r) return { ok: false, reason: 'no_pin' }
      if (r.locked) return { ok: false, reason: 'locked' }
      const good = pinProblem(pin) === null && sameHex(await derive(pin, hexToBytes(r.salt)), r.hash)
      if (good) {
        if (r.failures) await store.set(hash, JSON.stringify({ ...r, failures: 0 }))
        return { ok: true }
      }
      const failures = r.failures + 1
      const locked = failures >= PIN_TRIES
      await store.set(hash, JSON.stringify({ ...r, failures, locked }))
      return { ok: false, reason: 'wrong', triesLeft: Math.max(0, PIN_TRIES - failures), nowLocked: locked }
    }),

    remove: (hash: string) => serial(hash, () => store.remove(hash)),
  }
}

/** What the payer is told when a PIN check fails. */
export function pinRefusalText(c: Exclude<PinCheck, { ok: true }>): string {
  switch (c.reason) {
    case 'no_pin': return 'This card has no PIN yet.'
    case 'locked': return 'This card is locked after too many wrong PINs. Its owner unlocks it in Noir.'
    case 'wrong': return c.nowLocked
      ? 'Wrong PIN. The card is now locked; its owner unlocks it in Noir.'
      : `Wrong PIN. ${c.triesLeft} ${c.triesLeft === 1 ? 'try' : 'tries'} left.`
  }
}
