import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  NoirContractError, normalizeDeviceHash,
  type NoirAgentClient, type NoirOperation, type NoirEventType,
} from '@noirx402/agent-sdk'
import { presentedKey, type ApiKeyRecord, type KeyStore, type Scope } from './keys.js'
import { rateKeyForIp, type RateLimiter } from './ratelimit.js'
import { checkWebhookUrl, isEventType, MAX_WEBHOOKS_PER_KEY, type WebhookHub } from './webhooks.js'
import { ownerAuthFrom, RelayError, type PaymentRelay } from './relay.js'
import { bridgeErrorFrom, type GaianBridge } from './gaianRoutes.js'

export type NoirApiClient = Pick<NoirAgentClient,
  'config' | 'getPolicy' | 'getDeviceOwner' | 'getEscrowBalance' | 'getPendingBalance' | 'getPendingCount' | 'listDevices' | 'getPeriodRemaining' |
  'checkPayment' | 'prepare' | 'submit' | 'getEvents'>

export interface AppOptions {
  client: NoirApiClient
  keys: KeyStore
  limiter: RateLimiter
  hub: WebhookHub
  /** Requests per minute for keys that don't set their own. */
  defaultRateLimit: number
  corsOrigins?: string[]
  /**
   * Proxies in front of this server that append to X-Forwarded-For (a load
   * balancer = 1). 0 = use the socket address. Only the entry the outermost
   * trusted proxy appended is used; anything a client sends itself is ignored.
   */
  trustProxyHops?: number
  allowInsecureWebhooks?: boolean
  /** Payment-request relay (issue #C). Its routes use Stellar signatures, not API keys. */
  relay?: PaymentRelay
  /** Pay QR codes through Gaian. Its routes use the wallet's Stellar signature, not API keys. */
  gaian?: GaianBridge
  /** Per-client and whole-server requests per minute for the relay and Gaian routes (defaults below). */
  routeLimits?: Partial<typeof ROUTE_LIMITS>
  /** Where upstream error details go (default console.error). Never sent to callers. */
  logError?: (where: string, err: unknown) => void
}

/** Requests per minute: per client (IPv4 address or IPv6 /64) and for all clients together. */
export const ROUTE_LIMITS = {
  relayPerClient: 240,
  relayGlobal: 20_000,
  gaianPerClient: 60,
  gaianGlobal: 3_000,
}

const MAX_BODY = 64 * 1024
/** A signed payment request is well under 1 KB; a result is smaller still. */
const MAX_RELAY_BODY = 2 * 1024
/** How much of an oversized body is read and thrown away before the socket is cut. */
const DRAIN_LIMIT = 1024 * 1024

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}
const bad = (message: string) => new HttpError(400, 'invalid_request', message)

interface Ctx { key: ApiKeyRecord; params: string[]; query: URLSearchParams; body: () => Promise<Record<string, unknown>> }
type Handler = (ctx: Ctx) => Promise<unknown>
interface Route { method: string; pattern: RegExp; scope: Scope; handler: Handler }

const ADDRESS = /^[GC][A-Z2-7]{55}$/
const account = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !ADDRESS.test(v)) throw bad(`${field} must be a Stellar address (G… or C…)`)
  return v
}
const device = (v: unknown, field = 'deviceHash'): string => {
  try { return normalizeDeviceHash(String(v ?? '')) } catch { throw bad(`${field} must be 64 hex characters`) }
}
/** Amounts travel as decimal strings in the asset's smallest unit (stroops for XLM), never floats. */
const amount = (v: unknown, field = 'amount'): bigint => {
  if (typeof v === 'string' && /^\d{1,38}$/.test(v)) return BigInt(v)
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v)
  throw bad(`${field} must be a non-negative integer string in the asset's smallest unit`)
}

function operation(raw: unknown): NoirOperation {
  if (!raw || typeof raw !== 'object') throw bad('operation is required')
  const o = raw as Record<string, unknown>
  switch (o.kind) {
    case 'authorize':
      return {
        kind: 'authorize', deviceHash: device(o.deviceHash), merchant: account(o.merchant, 'merchant'),
        asset: account(o.asset, 'asset'), amount: amount(o.amount),
        nonce: o.nonce === undefined ? BigInt(Date.now()) : amount(o.nonce, 'nonce'),
      }
    case 'claim':
      return { kind: 'claim', token: account(o.token, 'token') }
    case 'registerAgent': {
      let expiresAt: Date | null = null
      if (o.expiresAt !== undefined && o.expiresAt !== null) {
        expiresAt = new Date(typeof o.expiresAt === 'number' ? o.expiresAt * 1000 : String(o.expiresAt))
        if (Number.isNaN(expiresAt.getTime())) throw bad('expiresAt must be an ISO date or unix seconds')
      }
      return {
        kind: 'registerAgent', deviceHash: device(o.deviceHash), agent: account(o.agent, 'agent'),
        asset: account(o.asset, 'asset'), maxAmount: amount(o.maxAmount, 'maxAmount'), expiresAt,
        // Daily limit: most the agent may pay per window. Omitted = no limit.
        ...(o.periodCap !== undefined ? { periodCap: amount(o.periodCap, 'periodCap') } : {}),
        ...(o.periodSecs !== undefined ? { periodSecs: Number(amount(o.periodSecs, 'periodSecs')) } : {}),
      }
    }
    case 'revokeAgent':
      return { kind: 'revokeAgent', deviceHash: device(o.deviceHash) }
    case 'fundEscrow':
    case 'defundEscrow':
      return { kind: o.kind, deviceHash: device(o.deviceHash), token: account(o.token, 'token'), amount: amount(o.amount) }
    default:
      throw bad('operation.kind must be one of authorize, claim, registerAgent, revokeAgent, fundEscrow, defundEscrow')
  }
}

function routes(o: AppOptions): Route[] {
  const { client, hub } = o
  const r = (method: string, path: string, scope: Scope, handler: Handler): Route =>
    ({ method, scope, handler, pattern: new RegExp(`^${path.replace(/:[a-z]+/g, '([^/]+)')}$`) })

  return [
    r('GET', '/v1/network', 'read', async () => ({
      rpcUrl: client.config.rpcUrl,
      networkPassphrase: client.config.networkPassphrase,
      contracts: client.config.contracts,
    })),

    r('GET', '/v1/devices/:hash', 'read', async ({ params }) => {
      const hash = device(params[0], 'device hash')
      const [owner, policy, escrowBalance] = await Promise.all([
        client.getDeviceOwner(hash), client.getPolicy(hash), client.getEscrowBalance(hash),
      ])
      if (!owner) throw new HttpError(404, 'device_not_found', 'No Noir device is registered with this hash')
      return { deviceHash: hash, owner, policy, escrowBalance }
    }),

    r('GET', '/v1/devices/:hash/policy', 'read', async ({ params }) => {
      const policy = await client.getPolicy(device(params[0], 'device hash'))
      if (!policy) throw new HttpError(404, 'agent_not_found', 'No agent policy for this device')
      return policy
    }),

    r('GET', '/v1/devices/:hash/period', 'read', async ({ params, query }) => {
      const hash = device(params[0], 'device hash')
      const agent = query.get('agent') ?? (await client.getPolicy(hash))?.agent
      if (!agent) throw new HttpError(404, 'agent_not_found', 'No agent policy for this device')
      return { agent, ...(await client.getPeriodRemaining(hash, account(agent, 'agent'))) }
    }),

    r('GET', '/v1/wallets/:address/devices', 'read', async ({ params }) =>
      ({ devices: await client.listDevices(account(params[0], 'address')) })),

    // Pending tap payments are kept per token: ?token=<token contract id> is required.
    r('GET', '/v1/merchants/:address/pending', 'read', async ({ params, query }) => {
      const merchant = account(params[0], 'address')
      const token = account(query.get('token') ?? '', 'token')
      const [pending, count] = await Promise.all([client.getPendingBalance(merchant, token), client.getPendingCount(merchant, token)])
      return { pending, count }
    }),

    r('POST', '/v1/payments/check', 'read', async ({ body }) => {
      const b = await body()
      return client.checkPayment({
        deviceHash: device(b.deviceHash), agent: account(b.agent, 'agent'),
        asset: account(b.asset, 'asset'), amount: amount(b.amount),
        ...(b.requireEscrow === false ? { requireEscrow: false } : {}),
      })
    }),

    r('GET', '/v1/events', 'read', async ({ query }) => {
      const limit = query.has('limit') ? Number(query.get('limit')) : undefined
      if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 200)) throw bad('limit must be 1-200')
      const cursor = query.get('cursor') ?? undefined
      const from = query.get('fromLedger')
      const startLedger = from === null ? undefined : Number(from)
      if (startLedger !== undefined && !(Number.isInteger(startLedger) && startLedger > 0)) throw bad('fromLedger must be a ledger number')
      return client.getEvents({ cursor, startLedger, limit })
    }),

    r('POST', '/v1/transactions/prepare', 'write', async ({ body }) => {
      const b = await body()
      const op = operation(b.operation)
      const xdr = await client.prepare(account(b.source, 'source'), op)
      return { xdr, networkPassphrase: client.config.networkPassphrase, operation: op }
    }),

    r('POST', '/v1/transactions/submit', 'write', async ({ body }) => {
      const b = await body()
      if (typeof b.xdr !== 'string' || b.xdr.length < 16) throw bad('xdr must be a signed transaction envelope (base64)')
      return { hash: await client.submit(b.xdr) }
    }),

    r('POST', '/v1/webhooks', 'webhooks', async ({ key, body }) => {
      const b = await body()
      if (typeof b.url !== 'string') throw bad('url is required')
      const urlErr = checkWebhookUrl(b.url, !!o.allowInsecureWebhooks)
      if (urlErr) throw bad(urlErr)
      if (hub.countFor(key.id) >= MAX_WEBHOOKS_PER_KEY) {
        throw new HttpError(409, 'too_many_webhooks', `A key can hold at most ${MAX_WEBHOOKS_PER_KEY} webhooks; delete one first`)
      }
      let types: NoirEventType[] | undefined
      if (b.types !== undefined) {
        if (!Array.isArray(b.types) || !b.types.every(isEventType)) throw bad('types must be a list of Noir event types')
        types = b.types
      }
      const sub = hub.create(key.id, {
        url: b.url, types,
        deviceHash: b.deviceHash === undefined ? undefined : device(b.deviceHash),
        merchant: b.merchant === undefined ? undefined : account(b.merchant, 'merchant'),
      })
      const { keyId: _k, ...out } = sub
      return out // the only time the secret is shown
    }),

    r('GET', '/v1/webhooks', 'webhooks', async ({ key }) => ({ webhooks: hub.list(key.id) })),

    r('DELETE', '/v1/webhooks/:id', 'webhooks', async ({ key, params }) => {
      if (!hub.remove(key.id, params[0])) throw new HttpError(404, 'not_found', 'No such webhook')
      return { deleted: true }
    }),
  ]
}

function send(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}) {
  const body = JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    ...headers,
  })
  res.end(body)
}

/** decodeURIComponent, with a malformed escape as a 400 rather than a crash into a 500. */
function decodeParam(v: string): string {
  try { return decodeURIComponent(v) } catch { throw bad('Malformed URL escape') }
}

function readBody(req: IncomingMessage, max = MAX_BODY): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size <= max) chunks.push(c)
      // Over the cap: answer 413 and discard the rest unread, so the client
      // still gets the answer; cut the connection only if it keeps going.
      else if (size - c.length <= max) reject(new HttpError(413, 'payload_too_large', `Body over ${Math.round(max / 1024)} KB`))
      else if (size > DRAIN_LIMIT) req.destroy()
    })
    req.on('end', () => {
      if (size > max) return
      if (size === 0) return resolve({})
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error()
        resolve(v)
      } catch { reject(bad('Body must be a JSON object')) }
    })
    req.on('error', reject)
  })
}

async function relayRoute(relay: PaymentRelay, req: IncomingMessage, url: URL): Promise<unknown> {
  const p = url.pathname
  let m: RegExpExecArray | null
  if (p === '/v1/relay/requests' && req.method === 'POST') {
    return relay.submit(await readBody(req, MAX_RELAY_BODY))
  }
  if ((m = /^\/v1\/relay\/requests\/([0-9a-f]{32})$/.exec(p)) && req.method === 'GET') return relay.status(m[1])
  if ((m = /^\/v1\/relay\/requests\/([0-9a-f]{32})\/result$/.exec(p)) && req.method === 'POST') {
    const b = await readBody(req, MAX_RELAY_BODY)
    const result = b.status === 'paid'
      ? { status: 'paid' as const, txHash: String(b.txHash ?? '') }
      : b.status === 'declined' ? { status: 'declined' as const, reason: typeof b.reason === 'string' ? b.reason : undefined } : null
    if (!result) throw bad('status must be "paid" (with txHash) or "declined"')
    return relay.report(m[1], result, ownerAuthFrom(req.headers))
  }
  if ((m = /^\/v1\/relay\/devices\/([^/]+)\/requests$/.exec(p)) && req.method === 'GET') {
    return { requests: await relay.pendingFor(device(decodeParam(m[1]), 'device hash'), ownerAuthFrom(req.headers)) }
  }
  throw new HttpError(404, 'not_found', 'No such relay endpoint')
}

/** The caller's address, for rate limits. See AppOptions.trustProxyHops. */
export function clientIp(req: IncomingMessage, trustProxyHops = 0): string {
  const socket = req.socket.remoteAddress ?? '?'
  if (trustProxyHops <= 0) return socket
  const raw = req.headers['x-forwarded-for']
  const hops = (Array.isArray(raw) ? raw.join(',') : raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return hops.length >= trustProxyHops ? hops[hops.length - trustProxyHops] : socket
}

/** The request handler. Pass it to `http.createServer`. */
export function createApp(o: AppOptions) {
  const table = routes(o)
  const cors = new Set(o.corsOrigins ?? [])
  const lim = { ...ROUTE_LIMITS, ...o.routeLimits }
  const logError = o.logError ?? ((where: string, e: unknown) => console.error(`[${where}] upstream error:`, (e as Error)?.message ?? e))
  /** Per-client bucket first, then the group's shared one; either can refuse. */
  const takeGroup = (group: string, req: IncomingMessage, perClient: number, global: number) => {
    const one = o.limiter.take(`${group}:${rateKeyForIp(clientIp(req, o.trustProxyHops))}`, perClient)
    return one.ok ? o.limiter.take(`${group}:*`, global) : one
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://noir.local')
    const origin = req.headers.origin
    const corsHeaders: Record<string, string> = origin && cors.has(origin)
      ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
      : {}

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...corsHeaders,
        'Access-Control-Allow-Methods': 'GET, POST, DELETE',
        'Access-Control-Allow-Headers': 'Authorization, X-API-Key, Content-Type, X-Noir-Owner, X-Noir-Timestamp, X-Noir-Signature',
        'Access-Control-Max-Age': '600',
      })
      return res.end()
    }

    if (url.pathname === '/v1/health') return send(res, 200, { ok: true }, corsHeaders)

    if (o.relay && url.pathname.startsWith('/v1/relay/')) {
      const limit = takeGroup('relay', req, lim.relayPerClient, lim.relayGlobal)
      if (!limit.ok) return send(res, 429, { error: { code: 'rate_limited', message: 'Too many requests' } }, { ...corsHeaders, 'Retry-After': String(limit.retryAfterSec) })
      try {
        return send(res, 200, await relayRoute(o.relay, req, url), corsHeaders)
      } catch (e) {
        if (e instanceof RelayError || e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } }, corsHeaders)
        // Details go to the log, not to the caller.
        logError('relay', e)
        return send(res, 502, { error: { code: 'upstream_error', message: 'Couldn’t reach Stellar. Try again.' } }, corsHeaders)
      }
    }

    if (o.gaian && url.pathname.startsWith('/v1/gaian/')) {
      const limit = takeGroup('gaian', req, lim.gaianPerClient, lim.gaianGlobal)
      if (!limit.ok) return send(res, 429, { error: { code: 'rate_limited', message: 'Too many requests' } }, { ...corsHeaders, 'Retry-After': String(limit.retryAfterSec) })
      try {
        return send(res, 200, await o.gaian.handle(req, url), corsHeaders)
      } catch (e) {
        const err = bridgeErrorFrom(e, logError)
        return send(res, err.status, { error: { code: err.code, message: err.message } }, corsHeaders)
      }
    }

    const matching = table.filter((rt) => rt.pattern.test(url.pathname))
    if (matching.length === 0) return send(res, 404, { error: { code: 'not_found', message: 'No such endpoint' } }, corsHeaders)
    const route = matching.find((rt) => rt.method === req.method)
    if (!route) return send(res, 405, { error: { code: 'method_not_allowed', message: `Use ${matching.map((m) => m.method).join(', ')}` } }, corsHeaders)

    const key = o.keys.verify(presentedKey(req.headers))
    if (!key) {
      return send(res, 401, { error: { code: 'unauthorized', message: 'Send a valid API key as "Authorization: Bearer noir_sk_…"' } },
        { ...corsHeaders, 'WWW-Authenticate': 'Bearer' })
    }
    if (!key.scopes.includes(route.scope)) {
      return send(res, 403, { error: { code: 'insufficient_scope', message: `This key lacks the "${route.scope}" scope` } }, corsHeaders)
    }

    const limit = key.rateLimit ?? o.defaultRateLimit
    const rl = o.limiter.take(key.id, limit)
    const rlHeaders = { ...corsHeaders, 'X-RateLimit-Limit': String(limit), 'X-RateLimit-Remaining': String(rl.remaining) }
    if (!rl.ok) {
      return send(res, 429, { error: { code: 'rate_limited', message: 'Too many requests' } },
        { ...rlHeaders, 'Retry-After': String(rl.retryAfterSec) })
    }

    try {
      const params = route.pattern.exec(url.pathname)!.slice(1).map(decodeParam)
      const data = await route.handler({ key, params, query: url.searchParams, body: () => readBody(req) })
      send(res, 200, data, rlHeaders)
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } }, rlHeaders)
      if (e instanceof NoirContractError) {
        return send(res, 422, { error: { code: 'contract_refused', contractError: e.errorName, message: e.message } }, rlHeaders)
      }
      // RPC/network details go to the log, not to the caller.
      logError('api', e)
      send(res, 502, { error: { code: 'upstream_error', message: 'Couldn’t reach Stellar. Try again.' } }, rlHeaders)
    }
  }
}
