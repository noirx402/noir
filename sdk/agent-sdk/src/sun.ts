/**
 * NTAG 424 DNA "Secure Unique NFC" (SUN) checks, per NXP AN12196.
 *
 * An NTAG213 sends the same UID on every tap, so a UID read once can be
 * replayed. An NTAG 424 DNA set up for SDM writes a fresh proof into its NDEF
 * URL on every tap: the UID and a tap counter encrypted with the card's
 * SDMMetaReadKey (`picc`), and a MAC over them keyed from its SDMFileReadKey
 * (`cmac`). Only someone with the card's keys can check it, and the counter
 * must go up, so a copied tap fails.
 *
 * In Noir the keys stay on the owner's phone and this check runs there
 * (issue Sensitive 2): Noir's server never sees a card key.
 */
import { cbc, cmac, ecb } from '@noble/ciphers/aes.js'
import { fromHex, toHex } from './bytes.js'

export interface SunKeys {
  /** SDMMetaReadKey (AES-128, 32 hex chars): decrypts the PICC data. */
  metaReadKey: string
  /** SDMFileReadKey (AES-128, 32 hex chars): keys the MAC. */
  fileReadKey: string
}

export type SunResult =
  | { ok: true; uid: string; counter: number }
  | { ok: false; reason: 'malformed' | 'bad_picc' | 'bad_mac' | 'uid_mismatch' | 'replayed' }

/** `picc` and `cmac` from a tapped card's NDEF URL (e.g. `?picc_data=…&cmac=…`). */
export function parseSunUrl(url: string): { picc: string; cmac: string } | null {
  let q: URLSearchParams
  try { q = new URL(url).searchParams } catch { return null }
  const picc = (q.get('picc_data') ?? q.get('e') ?? q.get('p') ?? '').toLowerCase()
  const mac = (q.get('cmac') ?? q.get('c') ?? q.get('m') ?? '').toLowerCase()
  return /^[0-9a-f]{32}$/.test(picc) && /^[0-9a-f]{16}$/.test(mac) ? { picc, cmac: mac } : null
}

const key16 = (hex: string) => {
  const k = fromHex(hex)
  if (k.length !== 16) throw new Error('NTAG 424 keys are 16 bytes (32 hex characters).')
  return k
}

/**
 * Decrypts the PICC data and checks the MAC. Pass `expectedUid` (the UID the
 * card was linked with) and `lastCounter` (the highest counter already
 * accepted) to refuse a different card or a replayed tap.
 */
export function verifySun(
  sun: { picc: string; cmac: string },
  keys: SunKeys,
  opts: { expectedUid?: string; lastCounter?: number; macInput?: string } = {},
): SunResult {
  if (!/^[0-9a-f]{32}$/i.test(sun.picc) || !/^[0-9a-f]{16}$/i.test(sun.cmac)) return { ok: false, reason: 'malformed' }
  const plain = cbc(key16(keys.metaReadKey), new Uint8Array(16), { disablePadding: true }).decrypt(fromHex(sun.picc))
  // 0xC7: UID (7 bytes) and read counter (3 bytes) both mirrored.
  if (plain[0] !== 0xc7) return { ok: false, reason: 'bad_picc' }
  const uid = plain.slice(1, 8)
  const ctr = plain.slice(8, 11)
  const counter = ctr[0] | (ctr[1] << 8) | (ctr[2] << 16)

  // Session MAC key: CMAC(SDMFileReadKey, SV2), SV2 = 3CC3 0001 0080 ‖ UID ‖ counter.
  const sv2 = new Uint8Array([0x3c, 0xc3, 0x00, 0x01, 0x00, 0x80, ...uid, ...ctr])
  const session = cmac(sv2, key16(keys.fileReadKey))
  const full = cmac(new TextEncoder().encode(opts.macInput ?? ''), session)
  const truncated = full.filter((_, i) => i % 2 === 1)
  if (toHex(truncated) !== sun.cmac.toLowerCase()) return { ok: false, reason: 'bad_mac' }

  const uidHex = toHex(uid)
  if (opts.expectedUid && opts.expectedUid.replace(/[^0-9a-f]/gi, '').toLowerCase() !== uidHex) return { ok: false, reason: 'uid_mismatch' }
  // `!(a > b)` rather than `a <= b`: a lastCounter that isn't a number accepts nothing.
  if (opts.lastCounter !== undefined && !(counter > opts.lastCounter)) return { ok: false, reason: 'replayed' }
  return { ok: true, uid: uidHex, counter }
}

const dbl = (b: Uint8Array) => {
  const out = new Uint8Array(16)
  for (let i = 0; i < 16; i++) out[i] = ((b[i] << 1) | (i < 15 ? b[i + 1] >> 7 : 0)) & 0xff
  if (b[0] & 0x80) out[15] ^= 0x87
  return out
}

/**
 * NXP AN10922 AES-128 key diversification: a card key derived from a master
 * key and the card's own data (`input`: 1–31 bytes, typically UID ‖ AID ‖
 * system identifier). The result is CMAC(master, 0x01 ‖ input), with the
 * message always padded to 32 bytes as AN10922 §2.2 requires.
 *
 * One master key then serves every card, and a key read out of one card says
 * nothing about another card's keys.
 */
export function diversifyKey(masterKeyHex: string, input: Uint8Array): string {
  if (input.length < 1 || input.length > 31) throw new Error('Diversification input must be 1 to 31 bytes.')
  const k = key16(masterKeyHex)
  const L = ecb(k, { disablePadding: true }).encrypt(new Uint8Array(16))
  const k1 = dbl(L)
  const d = new Uint8Array(32)
  d[0] = 0x01
  d.set(input, 1)
  const padded = input.length + 1 < 32
  if (padded) d[input.length + 1] = 0x80
  const sub = padded ? dbl(k1) : k1
  for (let i = 0; i < 16; i++) d[16 + i] ^= sub[i]
  const mac = cbc(k, new Uint8Array(16), { disablePadding: true }).encrypt(d)
  return toHex(mac.slice(16, 32))
}

/** NTAG 424 DNA key slots Noir sets up for SUN. */
export const SUN_KEY_SLOTS = { appMaster: 0, metaRead: 1, fileRead: 2 } as const

/** System identifier mixed into every Noir card key ("NoirSUN"). */
const NOIR_SYSTEM_ID = new TextEncoder().encode('NoirSUN')

/**
 * Per-card keys for an NTAG 424 DNA, all diversified from one master key and
 * the card's 7-byte UID (AN10922 input: slot ‖ UID ‖ "NoirSUN"). The master
 * key is generated and kept on the owner's phone; Noir's server never sees it.
 */
export function deriveCardKeys(masterKeyHex: string, uidHex: string): SunKeys & { appMasterKey: string } {
  const uid = fromHex(uidHex.replace(/[^0-9a-f]/gi, ''))
  if (uid.length !== 7) throw new Error('An NTAG 424 DNA UID is 7 bytes (14 hex characters).')
  const input = (slot: number) => new Uint8Array([slot, ...uid, ...NOIR_SYSTEM_ID])
  return {
    appMasterKey: diversifyKey(masterKeyHex, input(SUN_KEY_SLOTS.appMaster)),
    metaReadKey: diversifyKey(masterKeyHex, input(SUN_KEY_SLOTS.metaRead)),
    fileReadKey: diversifyKey(masterKeyHex, input(SUN_KEY_SLOTS.fileRead)),
  }
}

/**
 * Builds the SUN message a card with these keys would write for `uid` at tap
 * `counter` (the inverse of `verifySun`). For tests, the security matrix and
 * simulators: a real card makes these itself. `pad` fills PICC bytes 11–15,
 * which a real card randomizes; pass fixed bytes for a reproducible message.
 */
export function makeSunMessage(keys: SunKeys, uidHex: string, counter: number, pad: Uint8Array = randomPad()): { picc: string; cmac: string } {
  const uid = fromHex(uidHex.replace(/[^0-9a-f]/gi, ''))
  if (uid.length !== 7) throw new Error('An NTAG 424 DNA UID is 7 bytes (14 hex characters).')
  if (!Number.isInteger(counter) || counter < 0 || counter > 0xffffff) throw new Error('The tap counter is 3 bytes.')
  if (pad.length !== 5) throw new Error('pad is 5 bytes.')
  const ctr = new Uint8Array([counter & 0xff, (counter >> 8) & 0xff, (counter >> 16) & 0xff])
  const plain = new Uint8Array([0xc7, ...uid, ...ctr, ...pad])
  const picc = cbc(key16(keys.metaReadKey), new Uint8Array(16), { disablePadding: true }).encrypt(plain)
  const sv2 = new Uint8Array([0x3c, 0xc3, 0x00, 0x01, 0x00, 0x80, ...uid, ...ctr])
  const full = cmac(new Uint8Array(0), cmac(sv2, key16(keys.fileReadKey)))
  return { picc: toHex(picc), cmac: toHex(full.filter((_, i) => i % 2 === 1)) }
}

function randomPad(): Uint8Array {
  const b = new Uint8Array(5)
  globalThis.crypto.getRandomValues(b)
  return b
}
