import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { isIP, type LookupFunction } from 'node:net'
import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { request as httpRequest } from 'node:http'
import { isPrivateIp } from './ip.js'
import {
  eventToJSON, normalizeDeviceHash, signWebhookBody, NOIR_EVENT_TYPES, SIGNATURE_HEADER,
  type NoirAgentClient, type NoirEvent, type NoirEventType,
} from '@noirx402/agent-sdk'

export interface Subscription {
  id: string
  /** API key that created it; only that key can list or delete it. */
  keyId: string
  url: string
  /** HMAC secret for X-Noir-Signature. Returned once, at creation. */
  secret: string
  types?: NoirEventType[]
  deviceHash?: string
  merchant?: string
  createdAt: string
}

export type PublicSubscription = Omit<Subscription, 'secret' | 'keyId'>

const RETRIES = 4
const BACKOFF_MS = 1000
const TIMEOUT_MS = 10_000
/** Webhooks one API key may hold. */
export const MAX_WEBHOOKS_PER_KEY = 20

export type ResolveHost = (host: string) => Promise<{ address: string; family: number }[]>
/** Sends one POST to `url`, connecting only to `address`. Resolves to the HTTP status. */
export type PostToAddress = (url: URL, address: { address: string; family: number }, headers: Record<string, string>, body: string) => Promise<number>

export class WebhookTargetError extends Error {}

/**
 * The address a delivery connects to. Every address the name resolves to must
 * be public (a name can mix a public and a private record); the request is
 * then pinned to the first one, so a second DNS answer can't swap in a
 * private address between this check and the connection (DNS rebinding).
 */
export async function resolveWebhookTarget(url: URL, resolve: ResolveHost, allowPrivate = false): Promise<{ address: string; family: number }> {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const family = isIP(host)
  const addrs = family ? [{ address: host, family }] : await resolve(host)
  if (addrs.length === 0) throw new WebhookTargetError(`${host} does not resolve`)
  if (!allowPrivate) {
    const bad = addrs.find((a) => isPrivateIp(a.address))
    if (bad) throw new WebhookTargetError(`${host} resolves to a non-public address`)
  }
  return addrs[0]
}

const defaultResolve: ResolveHost = (host) => dnsLookup(host, { all: true, verbatim: true })

/** node:http(s) with the socket pinned to the checked address; TLS still verifies the URL's hostname. No redirects are followed. */
const defaultPost: PostToAddress = (url, addr, headers, body) => new Promise((resolve, reject) => {
  const lookup: LookupFunction = (_host, opts, cb) => {
    if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [addr])
    else cb(null, addr.address, addr.family)
  }
  const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
    method: 'POST', headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) }, lookup, timeout: TIMEOUT_MS,
  }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
  req.on('timeout', () => req.destroy(new Error('timeout')))
  req.on('error', reject)
  req.end(body)
})

/** Rejects webhook targets that would point the gateway at itself or a private network. */
export function checkWebhookUrl(raw: string, allowInsecure: boolean): string | null {
  let u: URL
  try { u = new URL(raw) } catch { return 'url must be an absolute URL' }
  if (allowInsecure) return u.protocol === 'https:' || u.protocol === 'http:' ? null : 'url must be http(s)'
  if (u.protocol !== 'https:') return 'url must use https'
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    return 'url must be publicly reachable'
  }
  if (isIP(host) && isPrivateIp(host)) return 'url must be publicly reachable'
  return null
}


/**
 * Holds webhook subscriptions and runs one shared event watcher for all of
 * them, so N subscribers cost one RPC poll, not N. Delivery is at-least-once
 * with exponential backoff; receivers dedupe on `event.id`.
 */
export class WebhookHub {
  private subs = new Map<string, Subscription>()
  private stop?: () => void

  constructor(
    private client: Pick<NoirAgentClient, 'watch'>,
    private opts: {
      file?: string
      log?: (msg: string) => void
      /** DNS for delivery (default: the system resolver). */
      resolve?: ResolveHost
      /** The HTTP POST itself (default: node:https pinned to the checked address). */
      post?: PostToAddress
      /** Deliver to private addresses too (NOIR_API_ALLOW_INSECURE_WEBHOOKS, local development only). */
      allowPrivate?: boolean
      sleep?: (ms: number) => Promise<void>
    } = {},
  ) {
    if (opts.file && existsSync(opts.file)) {
      for (const s of JSON.parse(readFileSync(opts.file, 'utf8')) as Subscription[]) this.subs.set(s.id, s)
    }
  }

  start() {
    if (this.stop) return
    this.stop = this.client.watch({
      onEvent: (e) => { for (const s of this.subs.values()) if (matches(s, e)) void this.deliver(s, e) },
      onError: (err) => this.opts.log?.(`webhook watcher: ${String((err as Error)?.message ?? err)}`),
    })
  }

  close() { this.stop?.(); this.stop = undefined }

  create(keyId: string, input: { url: string; types?: NoirEventType[]; deviceHash?: string; merchant?: string }): Subscription {
    const sub: Subscription = {
      id: `wh_${randomBytes(8).toString('hex')}`,
      keyId,
      url: input.url,
      secret: `whsec_${randomBytes(32).toString('base64url')}`,
      ...(input.types?.length ? { types: input.types } : {}),
      ...(input.deviceHash ? { deviceHash: normalizeDeviceHash(input.deviceHash) } : {}),
      ...(input.merchant ? { merchant: input.merchant } : {}),
      createdAt: new Date().toISOString(),
    }
    this.subs.set(sub.id, sub)
    this.persist()
    return sub
  }

  /** How many webhooks this key holds (see MAX_WEBHOOKS_PER_KEY). */
  countFor(keyId: string): number {
    let n = 0
    for (const s of this.subs.values()) if (s.keyId === keyId) n++
    return n
  }

  list(keyId: string): PublicSubscription[] {
    return [...this.subs.values()].filter((s) => s.keyId === keyId).map(toPublic)
  }

  remove(keyId: string, id: string): boolean {
    const s = this.subs.get(id)
    if (!s || s.keyId !== keyId) return false
    this.subs.delete(id)
    this.persist()
    return true
  }

  private persist() {
    if (this.opts.file) writeFileSync(this.opts.file, JSON.stringify([...this.subs.values()], null, 2), { mode: 0o600 })
  }

  /** Exposed for tests; the watcher calls it for each matching event. */
  async deliver(s: Subscription, e: NoirEvent): Promise<'delivered' | 'refused' | 'gave_up'> {
    const post = this.opts.post ?? defaultPost
    const resolve = this.opts.resolve ?? defaultResolve
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const body = JSON.stringify({ subscription: s.id, event: eventToJSON(e) })
    const url = new URL(s.url)
    for (let attempt = 1; attempt <= RETRIES + 1; attempt++) {
      if (!this.subs.has(s.id)) return 'gave_up' // deleted mid-retry
      try {
        // Resolved and checked on every attempt: what the name pointed at when
        // it was registered says nothing about now.
        const addr = await resolveWebhookTarget(url, resolve, this.opts.allowPrivate)
        const status = await post(url, addr, { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: await signWebhookBody(s.secret, body) }, body)
        if (status >= 200 && status < 300) return 'delivered'
        if (status >= 400 && status < 500 && status !== 429) break
      } catch (err) {
        if (err instanceof WebhookTargetError) {
          this.opts.log?.(`webhook ${s.id}: refused target (${err.message})`)
          return 'refused'
        }
        /* network error: retry */
      }
      if (attempt <= RETRIES) await sleep(BACKOFF_MS * 2 ** (attempt - 1))
    }
    this.opts.log?.(`webhook ${s.id}: gave up on ${e.id}`)
    return 'gave_up'
  }
}

export function isEventType(t: unknown): t is NoirEventType {
  return typeof t === 'string' && (NOIR_EVENT_TYPES as readonly string[]).includes(t)
}

function matches(s: Subscription, e: NoirEvent): boolean {
  return (!s.types || s.types.includes(e.type)) &&
    (!s.deviceHash || ('deviceHash' in e && e.deviceHash === s.deviceHash)) &&
    (!s.merchant || ('merchant' in e && e.merchant === s.merchant))
}

const toPublic = ({ secret: _s, keyId: _k, ...pub }: Subscription): PublicSubscription => pub
