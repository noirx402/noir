import { isValidStellarAddress, isValidMemoText } from '@/lib/stellarAccount'

/**
 * Payment-request QR codes.
 *
 * Noir writes SEP-0007 `pay` URIs (`web+stellar:pay?destination=G…&amount=10`)
 * so any Stellar wallet can scan them, and reads those plus the two simpler
 * forms people actually point a camera at: a bare G… address, and the
 * `G…?asset=XLM` form older Noir builds put in the Receive QR.
 */

/**
 * Memo kinds besides text. Exchanges use MEMO_ID (and sometimes MEMO_HASH) to
 * credit a deposit, so one can never be dropped on the way to the payment.
 */
export type PaymentMemoType = 'id' | 'hash' | 'return'

export interface PaymentRequest {
  destination: string
  /** XLM, as entered (decimal string). Absent = payer chooses. */
  amount?: string
  /**
   * The memo. Text as written when `memoType` is absent; a decimal string for
   * `id`; 64 hex characters (32 bytes) for `hash` and `return`.
   */
  memo?: string
  memoType?: PaymentMemoType
  /** A token instead of XLM (SEP-0007 asset_code + asset_issuer). Absent = XLM. */
  asset?: { code: string; issuer: string }
  /** SEP-0007 network_passphrase, when the code names one. */
  networkPassphrase?: string
}

export type PaymentQrResult = { request: PaymentRequest } | { error: string }

const SEP7_PREFIX = 'web+stellar:pay?'
const PUBLIC_PASSPHRASE = 'Public Global Stellar Network ; September 2015'
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015'
const MAX_UINT64 = 18446744073709551615n

export const NOT_A_PAYMENT_QR = 'That QR code isn’t a Stellar address or payment request.'

function networkLabel(passphrase: string): string {
  return passphrase === PUBLIC_PASSPHRASE ? 'Mainnet' : passphrase === TESTNET_PASSPHRASE ? 'Testnet' : 'another Stellar network'
}

/** MEMO_ID: a whole number that fits in 64 bits. */
export function isValidMemoId(value: string): boolean {
  if (!/^\d{1,20}$/.test(value)) return false
  return BigInt(value) <= MAX_UINT64
}

/** SEP-0007 sends hash/return memos as base64; Stellar wants exactly 32 bytes. */
function base64ToHex32(value: string): string | null {
  const clean = value.replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, '')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null
  let bytes: Uint8Array
  try {
    if (typeof atob === 'function') bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0))
    else bytes = Uint8Array.from(Buffer.from(clean, 'base64'))
  } catch { return null }
  if (bytes.length !== 32) return null
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** "MEMO_ID" / "id" → 'id'; text → 'text'; anything else → null. */
function memoKind(raw: string | undefined): 'text' | PaymentMemoType | null {
  const t = (raw ?? 'MEMO_TEXT').trim().toUpperCase().replace(/^MEMO_/, '')
  if (t === 'TEXT') return 'text'
  if (t === 'ID') return 'id'
  if (t === 'HASH') return 'hash'
  if (t === 'RETURN') return 'return'
  return null
}

/** Build a SEP-0007 pay URI. XLM leaves asset_code out. */
export function buildPaymentRequestUri(req: PaymentRequest): string {
  const parts: [string, string][] = [['destination', req.destination]]
  if (req.amount && parseFloat(req.amount) > 0) parts.push(['amount', normaliseAmount(req.amount)])
  if (req.asset) parts.push(['asset_code', req.asset.code], ['asset_issuer', req.asset.issuer])
  if (req.memo?.trim() && !req.memoType) parts.push(['memo', req.memo.trim()], ['memo_type', 'MEMO_TEXT'])
  if (req.memo?.trim() && req.memoType === 'id') parts.push(['memo', req.memo.trim()], ['memo_type', 'MEMO_ID'])
  // SEP-0007: no passphrase means the public network, so any other one is named.
  if (req.networkPassphrase && req.networkPassphrase !== PUBLIC_PASSPHRASE) parts.push(['network_passphrase', req.networkPassphrase])
  return SEP7_PREFIX + parts.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
}

/**
 * Query-string parsing by hand: React Native's URLSearchParams is a partial
 * polyfill (get/set throw "not implemented" on some versions).
 */
function parseQuery(query: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const pair of query.split('&')) {
    if (!pair) continue
    const i = pair.indexOf('=')
    const key = decodeURIComponent((i < 0 ? pair : pair.slice(0, i)).replace(/\+/g, ' '))
    const value = i < 0 ? '' : decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '))
    if (!out.has(key)) out.set(key, value)
  }
  return out
}

/** Parse anything the scanner reads. Returns null when it can't be paid as written. */
export function parsePaymentQr(raw: string): PaymentRequest | null {
  const r = readPaymentQr(raw)
  return 'request' in r ? r.request : null
}

/**
 * Parse a scanned code and say why it can't be used. Nothing the code asks
 * for is dropped quietly: a memo Noir can't carry, or a code for another
 * network, refuses the whole code. `networkPassphrase` is the network the
 * wallet is on; when given, a code naming a different one is refused.
 */
export function readPaymentQr(raw: string, opts?: { networkPassphrase?: string }): PaymentQrResult {
  const text = raw.trim()
  if (!text) return { error: NOT_A_PAYMENT_QR }

  if (text.toLowerCase().startsWith(SEP7_PREFIX)) {
    let params: Map<string, string>
    try { params = parseQuery(text.slice(SEP7_PREFIX.length)) } catch { return { error: NOT_A_PAYMENT_QR } }
    const destination = params.get('destination')?.trim() ?? ''
    if (!isValidStellarAddress(destination)) return { error: 'This payment request has no valid Stellar address.' }
    const out: PaymentRequest = { destination }

    const passphrase = params.get('network_passphrase')?.trim()
    if (passphrase) {
      out.networkPassphrase = passphrase
      if (opts?.networkPassphrase && passphrase !== opts.networkPassphrase) {
        return { error: `This payment request is for ${networkLabel(passphrase)}, but Noir is on ${networkLabel(opts.networkPassphrase)}. Nothing was sent. Switch networks to pay it.` }
      }
    }

    // A token needs its issuer; a bare code other than XLM is ambiguous.
    const assetCode = params.get('asset_code')?.trim()
    if (assetCode && assetCode.toUpperCase() !== 'XLM') {
      const issuer = params.get('asset_issuer')?.trim() ?? ''
      if (!/^[A-Za-z0-9]{1,12}$/.test(assetCode) || !isValidStellarAddress(issuer)) {
        return { error: `This payment request asks for ${assetCode} without a valid issuer, so Noir can’t tell which token it means.` }
      }
      out.asset = { code: assetCode, issuer }
    }

    const amount = params.get('amount')?.trim()
    if (amount) {
      if (!/^\d+(\.\d{1,7})?$/.test(amount) || !(parseFloat(amount) > 0)) {
        return { error: 'This payment request has an amount Noir can’t read. Ask the recipient for a new code.' }
      }
      out.amount = amount
    }

    const memo = params.get('memo')
    if (memo) {
      const kind = memoKind(params.get('memo_type'))
      if (kind === 'text') {
        if (!isValidMemoText(memo)) return { error: 'This payment request’s memo is longer than Stellar allows, so it can’t be sent as written.' }
        out.memo = memo
      } else if (kind === 'id') {
        if (!isValidMemoId(memo.trim())) return { error: 'This payment request’s memo ID isn’t a valid number. Ask the recipient for a new code.' }
        out.memo = memo.trim()
        out.memoType = 'id'
      } else if (kind === 'hash' || kind === 'return') {
        const hex = base64ToHex32(memo)
        if (!hex) return { error: 'This payment request’s memo isn’t a valid 32-byte hash. Ask the recipient for a new code.' }
        out.memo = hex
        out.memoType = kind
      } else {
        return { error: 'This payment request uses a memo type Noir doesn’t support, so it wasn’t used.' }
      }
    }
    return { request: out }
  }

  // `G…` or legacy `G…?asset=XLM`
  const destination = text.split('?')[0]
  return isValidStellarAddress(destination) ? { request: { destination } } : { error: NOT_A_PAYMENT_QR }
}

/** How a memo reads on Review: "ID 12345", "Hash 1a2b…9f0e". */
export function describeMemo(memo: string, type?: PaymentMemoType): string {
  if (!type) return memo
  if (type === 'id') return memo
  return `${memo.slice(0, 8)}…${memo.slice(-8)}`
}

export function memoTypeLabel(type?: PaymentMemoType): string {
  return type === 'id' ? 'Memo ID' : type === 'hash' ? 'Memo hash' : type === 'return' ? 'Return memo' : 'Memo'
}

/** "10" / "10.50" → "10" / "10.5" (SEP-7 wants a plain decimal, max 7 places). */
function normaliseAmount(amount: string): string {
  const n = parseFloat(amount)
  return n.toFixed(7).replace(/\.?0+$/, '')
}
