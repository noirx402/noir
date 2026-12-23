/**
 * Gaian (https://developer.gaian.network) v2 client: pays a QR code (QR Ph,
 * VietQR, PIX, …) with USDC or XLM on Stellar. Gaian quotes, builds the
 * unsigned Stellar transaction, and pays the merchant out in local currency
 * under its own licences. The user's own wallet signs and submits the
 * payment straight to Gaian's deposit account.
 *
 * Gaian signs every API call with a tenant secret (HMAC), so the calls run
 * here, never in the app. This gateway holds that API credential only: no
 * user key, no user funds, no KYC data (users verify on Gaian's hosted page).
 */
import { createHmac, randomUUID } from 'node:crypto'

export const GAIAN_SANDBOX = 'https://sandbox.gaian.network'
export const GAIAN_PRODUCTION = 'https://api.gaian.network'
/** Gaian's chain id for Stellar. */
export const GAIAN_STELLAR = 148

export interface GaianOptions {
  baseUrl: string
  apiKey: string
  secret: string
  fetch?: typeof fetch
  now?: () => number
  requestId?: () => string
}

export class GaianError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly requestId?: string) {
    super(message)
  }
}

/** Compact JSON with keys sorted (the body Gaian signs and re-canonicalizes). */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

/**
 * X-Gaian-Signature: HMAC-SHA256(secret, apiKey + METHOD + path + query + body + timestamp),
 * Base64URL with the `=` padding kept (Gaian's documented recipe).
 */
export function gaianSignature(secret: string, apiKey: string, method: string, path: string, query: string, body: string, ts: number): string {
  return createHmac('sha256', secret)
    .update(apiKey + method.toUpperCase() + path + query + body + String(ts))
    .digest('base64').replace(/\+/g, '-').replace(/\//g, '_')
}

export interface GaianQrInfo {
  isValid: boolean; country: string; qrProvider: string; bankName?: string; accountNumber: string
  beneficiaryName: string; amount?: number; currency?: string; purpose?: string
}
export interface GaianQuote {
  quoteId: string; fiatAmount: number; fiatCurrency: string; settlementAmount: string; settlementCurrency: string
  exchangeRate: string; protocolFeeUsd?: string; tenantFeeUsd?: string; expiresAt: string; qrInfo?: GaianQrInfo
}
export interface GaianOrder {
  orderId: string; status: number; statusLabel: string; depositAddress: string; encodedTransaction: string
  expiresAt: string; memo?: string; sourceAsset?: 'XLM' | 'USDC'; sendMax?: string
  settlementAmount: string; settlementCurrency: string; tokenAddress: string
}
export interface GaianOrderStatus {
  orderId: string; status: number; statusLabel: string; transactionHash?: string; fiatAmount?: number
  fiatCurrency?: string; settlementAmount?: string; settlementCurrency?: string; createdAt?: string; updatedAt?: string
}
export interface GaianVerify { orderId: string; status: 0 | 1 | 2; statusLabel: string; transactionHash: string; message?: string; reasonCode?: string }
export type GaianMarkets = Record<string, { status: 'APPROVED' | 'PENDING' | 'NOT_STARTED' | 'REJECTED'; rejectReason?: string; action?: string }>

/** Terminal order statuses: completed, failed, cancelled, expired. */
export const GAIAN_TERMINAL = new Set([10, 20, 21, 22])

export class GaianClient {
  private readonly fetch: typeof fetch
  private readonly now: () => number
  private readonly requestId: () => string

  constructor(private readonly o: GaianOptions) {
    this.fetch = o.fetch ?? fetch
    this.now = o.now ?? Date.now
    this.requestId = o.requestId ?? randomUUID
  }

  async call<T>(method: 'GET' | 'POST', path: string, opts: { body?: unknown; query?: Record<string, string> } = {}): Promise<T> {
    const query = opts.query ? new URLSearchParams(opts.query).toString() : ''
    const body = opts.body === undefined ? '' : canonicalJson(opts.body)
    const ts = Math.floor(this.now() / 1000)
    const headers: Record<string, string> = {
      'X-Gaian-Key': this.o.apiKey,
      'X-Gaian-Timestamp': String(ts),
      'X-Gaian-Signature': gaianSignature(this.o.secret, this.o.apiKey, method, path, query, body, ts),
      'X-Request-ID': this.requestId(),
      // Gaian's edge blocks default client user agents.
      'User-Agent': 'noir-api/0.1 (+https://github.com/noirx402)',
      Accept: 'application/json',
    }
    if (body) headers['Content-Type'] = 'application/json'
    const res = await this.fetch(`${this.o.baseUrl.replace(/\/$/, '')}${path}${query ? `?${query}` : ''}`, {
      method, headers, body: body || undefined,
    })
    const text = await res.text()
    let json: any = null
    try { json = text ? JSON.parse(text) : null } catch { /* plain-text edge error */ }
    if (!res.ok || json?.success === false) {
      const err = json?.error
      throw new GaianError(res.status, err?.code ?? (res.status === 404 ? 'NOT_FOUND' : 'GAIAN_ERROR'),
        err?.message ?? json?.message ?? (text.slice(0, 200) || res.statusText), json?.requestId)
    }
    // Payment endpoints wrap results in { success, requestId, data }; Create Wallet returns a flat object.
    return (json && 'data' in json ? json.data : json) as T
  }

  createUser() { return this.call<{ userId: string }>('POST', '/api/v2/users') }
  linkWallet(userId: string, address: string) {
    return this.call<{ address: string; isPrimary: boolean }>('POST', `/api/v2/users/${encodeURIComponent(userId)}/wallets`, { body: { address, chain: 'stellar' } })
  }
  async userByWallet(address: string): Promise<{ id: string; kycStatus?: string } | null> {
    try {
      return await this.call<{ id: string; kycStatus?: string }>('GET', `/api/v2/users/wallet/${encodeURIComponent(address)}`)
    } catch (e) {
      if (e instanceof GaianError && e.status === 404) return null
      throw e
    }
  }
  kycUrl(userId: string, callbackUrl?: string) {
    return this.call<{ url: string }>('POST', `/api/v2/users/${encodeURIComponent(userId)}/kyc-url`, { body: callbackUrl ? { callbackUrl } : {} })
  }
  async markets(userId: string): Promise<GaianMarkets> {
    return (await this.call<{ markets: GaianMarkets }>('GET', `/api/v2/users/${encodeURIComponent(userId)}/markets`)).markets
  }
  parseQr(qrString: string, userId: string) {
    return this.call<GaianQrInfo>('POST', '/api/v2/parseQr', { body: { qrString, userId } })
  }
  quote(p: { qrString: string; amount: number; userId: string; fromAddress: string; country?: string }) {
    return this.call<GaianQuote>('POST', '/api/v2/quote', {
      body: { ...p, chainId: GAIAN_STELLAR, settlementCurrency: 'USDC' },
    })
  }
  placeOrder(quoteId: string, sourceAsset: 'XLM' | 'USDC') {
    return this.call<GaianOrder>('POST', '/api/v2/orders', { body: { quoteId, sourceAsset } })
  }
  verifyOrder(orderId: string, transactionHash: string) {
    return this.call<GaianVerify>('POST', `/api/v2/orders/${encodeURIComponent(orderId)}/verify`, { body: { transactionHash } })
  }
  getOrder(orderId: string) {
    return this.call<GaianOrderStatus>('GET', `/api/v2/orders/${encodeURIComponent(orderId)}`)
  }
}
