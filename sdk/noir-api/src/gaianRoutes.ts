/**
 * /v1/gaian/*: lets a Noir wallet pay a QR code through Gaian.
 *
 * The caller is a wallet, proven by a Stellar signature over this exact
 * request (X-Noir-Owner / X-Noir-Timestamp / X-Noir-Signature over
 * `noir-relay:gaian\n<METHOD> <path> <sha256(body)>\n<ts>`). The gateway
 * never sees the wallet's key: it signs Gaian API calls with its own tenant
 * credential, and the wallet signs and submits the Stellar payment itself.
 *
 * Every Gaian user, quote and order is tied to the wallet that created it, so
 * one wallet can't read or act on another's (the tenant key could).
 */
import type { IncomingMessage } from 'node:http'
import { StrKey } from '@stellar/stellar-sdk'
import { relayAuthBytes, requestAuthSubject, verifyStellarSignature } from '@noirx402/agent-sdk'
import { GaianClient, GaianError, GAIAN_TERMINAL } from './gaian.js'
import { RateLimiter } from './ratelimit.js'
import { ReplayCache } from './replay.js'

const AUTH_WINDOW_SEC = 60
const MAX_BODY = 16 * 1024
const KEEP_MS = 24 * 60 * 60_000
const MAX_TRACKED = 100_000
const MAX_USERS_CACHED = 50_000
const HOUR_MS = 60 * 60_000

/** Account set-up calls (POST /account, /kyc-url) per wallet per hour, and new Gaian users per hour for the whole gateway. */
export const GAIAN_ACCOUNT_LIMITS = { perWalletPerHour: 10, newUsersPerHour: 200 }

export class BridgeError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export interface GaianBridgeOptions {
  client: GaianClient
  /** Gaian's market for the QR codes this deployment serves (e.g. PH). Undefined = read from the QR. */
  defaultCountry?: string
  now?: () => number
  accountLimits?: Partial<typeof GAIAN_ACCOUNT_LIMITS>
}

export class GaianBridge {
  private readonly users = new Map<string, string>() // wallet → Gaian userId (LRU, a cache only)
  private readonly owners = new Map<string, { wallet: string; at: number }>() // quoteId / orderId → wallet
  private readonly now: () => number
  private readonly replays: ReplayCache
  private readonly limits: RateLimiter
  private readonly accountLimits: typeof GAIAN_ACCOUNT_LIMITS

  constructor(private readonly o: GaianBridgeOptions) {
    this.now = o.now ?? Date.now
    this.replays = new ReplayCache(2 * AUTH_WINDOW_SEC * 1000, 200_000, () => this.now())
    this.limits = new RateLimiter(() => this.now(), 50_000)
    this.accountLimits = { ...GAIAN_ACCOUNT_LIMITS, ...o.accountLimits }
  }

  /** Routes one request; returns the JSON to send. */
  async handle(req: IncomingMessage, url: URL): Promise<unknown> {
    const raw = await readRaw(req)
    const wallet = this.authenticate(req, url, raw)
    const body = raw ? parseObject(raw) : {}
    const p = url.pathname
    let m: RegExpExecArray | null

    if (p === '/v1/gaian/account' && req.method === 'POST') {
      this.limitAccountCalls(wallet)
      const userId = await this.userFor(wallet, true)
      const markets = await this.o.client.markets(userId!)
      return { userId, markets }
    }
    if (p === '/v1/gaian/kyc-url' && req.method === 'POST') {
      this.limitAccountCalls(wallet)
      const userId = await this.userFor(wallet, true)
      const cb = typeof body.callbackUrl === 'string' && /^https:\/\//.test(body.callbackUrl) ? body.callbackUrl : undefined
      return this.o.client.kycUrl(userId!, cb)
    }
    if (p === '/v1/gaian/quote' && req.method === 'POST') {
      const qrString = str(body.qrString, 'qrString', 1024)
      const amount = Number(body.amount)
      if (!Number.isFinite(amount) || amount <= 0) throw new BridgeError(400, 'invalid_request', 'amount must be a positive number (in the QR’s currency)')
      const userId = await this.userFor(wallet, false)
      if (!userId) throw new BridgeError(409, 'no_account', 'Set up Gaian for this wallet first (POST /v1/gaian/account)')
      this.roomToOwn()
      const country = typeof body.country === 'string' ? body.country : this.o.defaultCountry
      const quote = await this.o.client.quote({ qrString, amount, userId, fromAddress: wallet, ...(country ? { country } : {}) })
      this.own(quote.quoteId, wallet)
      return quote
    }
    if (p === '/v1/gaian/orders' && req.method === 'POST') {
      const quoteId = str(body.quoteId, 'quoteId', 128)
      this.mustOwn(quoteId, wallet)
      this.roomToOwn()
      const sourceAsset = body.sourceAsset === 'USDC' ? 'USDC' : 'XLM'
      const order = await this.o.client.placeOrder(quoteId, sourceAsset)
      this.own(order.orderId, wallet)
      return order
    }
    if ((m = /^\/v1\/gaian\/orders\/([A-Za-z0-9_-]{1,128})\/verify$/.exec(p)) && req.method === 'POST') {
      this.mustOwn(m[1], wallet)
      const hash = str(body.transactionHash, 'transactionHash', 64)
      if (!/^[0-9a-f]{64}$/i.test(hash)) throw new BridgeError(400, 'invalid_request', 'transactionHash must be 64 hex characters')
      return this.o.client.verifyOrder(m[1], hash.toLowerCase())
    }
    if ((m = /^\/v1\/gaian\/orders\/([A-Za-z0-9_-]{1,128})$/.exec(p)) && req.method === 'GET') {
      this.mustOwn(m[1], wallet)
      const s = await this.o.client.getOrder(m[1])
      return { ...s, terminal: GAIAN_TERMINAL.has(s.status) }
    }
    throw new BridgeError(404, 'not_found', 'No such Gaian endpoint')
  }

  /** The Stellar account that signed this exact request. */
  private authenticate(req: IncomingMessage, url: URL, raw: string): string {
    const h = (k: string) => { const v = req.headers[k]; return (Array.isArray(v) ? v[0] : v) ?? '' }
    const wallet = h('x-noir-owner')
    const ts = Number(h('x-noir-timestamp'))
    if (!StrKey.isValidEd25519PublicKey(wallet) || !Number.isInteger(ts) || Math.abs(Math.floor(this.now() / 1000) - ts) > AUTH_WINDOW_SEC) {
      throw new BridgeError(401, 'unauthorized', 'Sign the request with your wallet key (X-Noir-Owner, X-Noir-Timestamp, X-Noir-Signature)')
    }
    const subject = requestAuthSubject(req.method ?? 'GET', url.pathname + url.search, raw)
    const signature = h('x-noir-signature')
    if (!verifyStellarSignature(wallet, relayAuthBytes('gaian', subject, ts), signature)) {
      throw new BridgeError(401, 'unauthorized', 'Wallet signature does not verify for this request')
    }
    // A signed request is good once, even inside its 60-second window.
    const seen = this.replays.claim(`${wallet}:${signature}`)
    if (seen === 'replay') throw new BridgeError(401, 'replayed', 'This signature was already used; sign the request again')
    if (seen === 'full') throw new BridgeError(503, 'busy', 'The gateway is busy; try again shortly')
    return wallet
  }

  /** Account set-up talks to Gaian (and may create a user there): limited per wallet. */
  private limitAccountCalls(wallet: string) {
    if (!this.limits.take(`wallet:${wallet}`, this.accountLimits.perWalletPerHour, HOUR_MS).ok) {
      throw new BridgeError(429, 'rate_limited', 'Too many account requests for this wallet; try again later')
    }
  }

  private async userFor(wallet: string, create: boolean): Promise<string | null> {
    const cached = this.users.get(wallet)
    if (cached) {
      this.users.delete(wallet) // LRU: move to the newest end
      this.users.set(wallet, cached)
      return cached
    }
    const found = await this.o.client.userByWallet(wallet)
    let id = found?.id ?? null
    if (!id && create) {
      // Every new wallet makes a user on Gaian's side: cap them for the whole gateway.
      if (!this.limits.take('new-users', this.accountLimits.newUsersPerHour, HOUR_MS).ok) {
        throw new BridgeError(429, 'rate_limited', 'Too many new accounts right now; try again later')
      }
      id = (await this.o.client.createUser()).userId
      await this.o.client.linkWallet(id, wallet)
    }
    if (id) {
      if (this.users.size >= MAX_USERS_CACHED) {
        const oldest = this.users.keys().next().value
        if (oldest !== undefined) this.users.delete(oldest)
      }
      this.users.set(wallet, id)
    }
    return id
  }

  /** Checked before asking Gaian for a quote or order, so a full table never strands one. */
  private roomToOwn() {
    if (this.owners.size >= MAX_TRACKED) this.sweep()
    if (this.owners.size >= MAX_TRACKED) throw new BridgeError(503, 'busy', 'The gateway is busy; try again shortly')
  }

  private own(id: string, wallet: string) {
    this.owners.set(id, { wallet, at: this.now() })
  }
  private mustOwn(id: string, wallet: string) {
    const o = this.owners.get(id)
    // Unknown and someone else's look the same, so ids can't be probed.
    if (!o || o.wallet !== wallet) throw new BridgeError(404, 'not_found', 'No such quote or order for this wallet')
  }
  private sweep() {
    const cutoff = this.now() - KEEP_MS
    for (const [k, v] of this.owners) if (v.at < cutoff) this.owners.delete(k)
  }
}

/**
 * Gaian errors as the gateway's error shape, keeping Gaian's code for the app
 * (it acts on e.g. gaian_ERR_KYC_REQUIRED). Gaian's own message text and any
 * network error go to the log only: the caller gets a fixed message.
 */
export function bridgeErrorFrom(
  e: unknown,
  log: (where: string, err: unknown) => void = () => {},
): { status: number; code: string; message: string } {
  if (e instanceof BridgeError) return e
  log('gaian', e instanceof GaianError ? `${e.status} ${e.code} ${e.message} (request ${e.requestId ?? '?'})` : e)
  if (e instanceof GaianError) {
    // Gaian rejecting our own tenant credential is the gateway's problem, not the user's.
    const status = e.status === 401 || e.status >= 500 ? 502 : e.status
    const code = /^[A-Za-z0-9_]{1,64}$/.test(e.code) ? e.code : 'GAIAN_ERROR'
    return {
      status, code: `gaian_${code}`,
      message: status === 502 ? 'The payment provider is unavailable. Try again.' : 'The payment provider refused this request.',
    }
  }
  return { status: 502, code: 'upstream_error', message: 'The payment provider is unavailable. Try again.' }
}

function str(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new BridgeError(400, 'invalid_request', `${field} is required`)
  return v.trim()
}

function parseObject(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch { /* fall through */ }
  throw new BridgeError(400, 'invalid_request', 'Body must be a JSON object')
}

function readRaw(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) { reject(new BridgeError(413, 'too_large', 'Body too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
