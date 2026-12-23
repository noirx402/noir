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
import { cbc, cmac } from '@noble/ciphers/aes.js'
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
  if (opts.lastCounter !== undefined && counter <= opts.lastCounter) return { ok: false, reason: 'replayed' }
  return { ok: true, uid: uidHex, counter }
}
