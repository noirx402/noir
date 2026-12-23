/**
 * QR Ph: the Philippines' national QR standard (EMVCo merchant-presented
 * QR). Recognises a scanned code as a peso payment so the scanner can open
 * "Pay QR Ph" instead of treating it as a Stellar address. The code itself
 * is passed unchanged to Gaian, which reads it again; this parser only
 * decides what to show and refuses damaged codes (bad checksum).
 */

export interface QrPh {
  /** The scanned text, untouched. */
  raw: string
  /** Static codes leave the amount to the payer; dynamic ones fix it. */
  kind: 'static' | 'dynamic'
  merchantName: string
  city?: string
  /** Pesos, when the code carries an amount. */
  amount?: string
  /** Reverse-domain id of the scheme in the merchant account field, e.g. com.p2pqrpay. */
  scheme?: string
  /** Bank or wallet code (BIC) in the merchant account field, when present. */
  acquirer?: string
  /** Merchant category code. */
  mcc?: string
}

type Tlv = Map<string, string>

/** EMVCo "ID (2) · length (2) · value" fields. Null when the lengths don't add up. */
export function parseTlv(s: string): Tlv | null {
  const out: Tlv = new Map()
  let i = 0
  while (i < s.length) {
    if (i + 4 > s.length) return null
    const id = s.slice(i, i + 2)
    const len = Number(s.slice(i + 2, i + 4))
    if (!/^\d{2}$/.test(id) || !Number.isInteger(len) || !/^\d{2}$/.test(s.slice(i + 2, i + 4))) return null
    const v = s.slice(i + 4, i + 4 + len)
    if (v.length !== len) return null
    out.set(id, v)
    i += 4 + len
  }
  return out
}

/** CRC-16/CCITT-FALSE over everything up to and including "6304". */
export function crc16(s: string): string {
  let c = 0xffff
  for (const byte of new TextEncoder().encode(s)) {
    c ^= byte << 8
    for (let b = 0; b < 8; b++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff
  }
  return c.toString(16).toUpperCase().padStart(4, '0')
}

/** A QR Ph payment code, or null for anything else (Stellar QRs, URLs, damaged codes). */
export function parseQrPh(raw: string): QrPh | null {
  const text = raw.trim()
  if (!text.startsWith('000201')) return null
  const crcAt = text.lastIndexOf('6304')
  if (crcAt < 0 || crcAt !== text.length - 8) return null
  if (crc16(text.slice(0, crcAt + 4)) !== text.slice(crcAt + 4).toUpperCase()) return null
  const f = parseTlv(text)
  if (!f) return null
  // Philippine peso, Philippines.
  if (f.get('58') !== 'PH' || (f.has('53') && f.get('53') !== '608')) return null

  let scheme: string | undefined, acquirer: string | undefined
  for (let id = 26; id <= 51; id++) {
    const v = f.get(String(id))
    if (!v) continue
    const sub = parseTlv(v)
    const guid = sub?.get('00')
    if (guid && /^(com\.p2pqrpay|ph\.ppmi|ph\.qrph)/i.test(guid)) { scheme = guid; acquirer = sub?.get('01'); break }
    if (!scheme && guid) { scheme = guid; acquirer = sub?.get('01') }
  }
  if (!scheme) return null

  const amount = f.get('54')
  return {
    raw: text,
    kind: f.get('01') === '12' ? 'dynamic' : 'static',
    merchantName: (f.get('59') ?? '').trim() || 'Merchant',
    city: f.get('60')?.trim() || undefined,
    amount: amount && /^\d+(\.\d{1,2})?$/.test(amount) && Number(amount) > 0 ? amount : undefined,
    scheme, acquirer,
    mcc: f.get('52'),
  }
}
