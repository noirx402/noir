import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Keypair } from '@stellar/stellar-sdk'
import {
  TESTNET, createPaymentRequest, signPaymentRequest, relayAuthHeaders, requestAuthSubject,
  type SignedPaymentRequest, type NoirEvent,
} from '@noirx402/agent-sdk'
import { createApp, type NoirApiClient } from '../src/app.js'
import { generateKey, KeyStore } from '../src/keys.js'
import { RateLimiter, rateKeyForIp } from '../src/ratelimit.js'
import { isPrivateIp } from '../src/ip.js'
import { resolveWebhookTarget, WebhookHub, MAX_WEBHOOKS_PER_KEY, type PostToAddress } from '../src/webhooks.js'
import { PaymentRelay, ownerAuthFrom } from '../src/relay.js'
import { GaianClient } from '../src/gaian.js'
import { GaianBridge, bridgeErrorFrom } from '../src/gaianRoutes.js'
import { GaianError } from '../src/gaian.js'

const HASH = 'ef'.repeat(32)
const owner = Keypair.random()
const asset = TESTNET.contracts.paymentEscrow

const mkRequest = (merchant: Keypair, now: number, extra: Record<string, unknown> = {}): SignedPaymentRequest =>
  signPaymentRequest(createPaymentRequest({
    network: TESTNET.networkPassphrase, deviceHash: HASH, merchant: merchant.publicKey(), asset, amount: 5n, label: 'Shop', now,
  }), merchant.secret()) as SignedPaymentRequest & typeof extra

function mkRelay(signers: () => string[] = () => [owner.publicKey()]) {
  const clock = { t: Date.now() }
  let lookups = 0
  const relay = new PaymentRelay({
    networkPassphrase: TESTNET.networkPassphrase,
    getDeviceSigners: async () => { lookups++; return signers() },
    now: () => clock.t,
  })
  const auth = (kp: Keypair, action: 'poll' | 'result', subject: string) =>
    ownerAuthFrom(Object.fromEntries(Object.entries(relayAuthHeaders(kp.secret(), action, subject, clock.t)).map(([k, v]) => [k.toLowerCase(), v])))
  return { relay, clock, auth, lookups: () => lookups }
}

describe('relay hardening', () => {
  it('H2: stores only the signed fields, never extra ones', async () => {
    const { relay, auth } = mkRelay()
    const signed = mkRequest(Keypair.random(), Date.now())
    const padded = { ...signed, junk: 'x'.repeat(500), request: { ...signed.request, displayName: 'Pay here: evil.example' } }
    await relay.submit(padded)
    const [got] = await relay.pendingFor(HASH, auth(owner, 'poll', HASH))
    expect(got.signed).toEqual(signed)
    expect(JSON.stringify(got.signed)).not.toMatch(/junk|displayName/)
  })

  it('H2: refuses a non-object sun or an oversized signature', async () => {
    const { relay } = mkRelay()
    const signed = mkRequest(Keypair.random(), Date.now())
    await expect(relay.submit({ ...signed, request: { ...signed.request, sun: 'x' } })).rejects.toThrow(/invalid/)
    await expect(relay.submit({ ...signed, signature: 'A'.repeat(4000) })).rejects.toThrow(/invalid/)
  })

  it('H1 (relay side): one transaction hash settles one request only', async () => {
    const { relay, auth, clock } = mkRelay()
    const m = Keypair.random()
    const a = await relay.submit(mkRequest(m, clock.t))
    const b = await relay.submit(mkRequest(m, clock.t))
    const tx = 'c'.repeat(64)
    await relay.report(a.id, { status: 'paid', txHash: tx }, auth(owner, 'result', a.id))
    await expect(relay.report(b.id, { status: 'paid', txHash: tx }, auth(owner, 'result', b.id)))
      .rejects.toMatchObject({ status: 409, code: 'tx_already_used' })
  })

  it('M2: one merchant key holds at most 3 open requests per card; other shops still get through', async () => {
    const { relay, clock } = mkRelay()
    const greedy = Keypair.random()
    for (let i = 0; i < 3; i++) await relay.submit(mkRequest(greedy, clock.t))
    await expect(relay.submit(mkRequest(greedy, clock.t))).rejects.toThrow(/open requests/)
    expect((await relay.submit(mkRequest(Keypair.random(), clock.t))).id).toMatch(/^[0-9a-f]{32}$/)
  })

  it('M2: the per-card cap still holds across many merchants, and frees up on expiry', async () => {
    const { relay, clock } = mkRelay()
    for (let i = 0; i < 20; i++) await relay.submit(mkRequest(Keypair.random(), clock.t))
    await expect(relay.submit(mkRequest(Keypair.random(), clock.t))).rejects.toThrow(/this card/)
    clock.t += 61_000
    expect((await relay.submit(mkRequest(Keypair.random(), clock.t))).id).toBeTruthy()
  })

  it('L2: a signed poll or result is good once', async () => {
    const { relay, auth, clock } = mkRelay()
    const a = auth(owner, 'poll', HASH)
    await relay.pendingFor(HASH, a)
    await expect(relay.pendingFor(HASH, a)).rejects.toMatchObject({ status: 401, code: 'replayed' })
    const { id } = await relay.submit(mkRequest(Keypair.random(), clock.t))
    const r = auth(owner, 'result', id)
    await expect(relay.report(id, { status: 'declined' }, r)).resolves.toMatchObject({ status: 'declined' })
    await expect(relay.report(id, { status: 'declined' }, r)).rejects.toMatchObject({ code: 'replayed' })
  })

  it('L2: a signature whose ownership lookup failed upstream can be retried', async () => {
    let fail = true
    const relay = new PaymentRelay({
      networkPassphrase: TESTNET.networkPassphrase,
      getDeviceSigners: async () => { if (fail) throw new Error('rpc down'); return [owner.publicKey()] },
    })
    const a = ownerAuthFrom(Object.fromEntries(Object.entries(relayAuthHeaders(owner.secret(), 'poll', HASH)).map(([k, v]) => [k.toLowerCase(), v])))
    await expect(relay.pendingFor(HASH, a)).rejects.toThrow('rpc down')
    fail = false
    await expect(relay.pendingFor(HASH, a)).resolves.toEqual([])
  })

  it('L3: an unregistered card is not cached, and signers refresh after 30 s', async () => {
    let keys: string[] = []
    const { relay, auth, clock, lookups } = mkRelay(() => keys)
    await expect(relay.pendingFor(HASH, auth(owner, 'poll', HASH))).rejects.toMatchObject({ status: 403 })
    keys = [owner.publicKey()]
    clock.t += 1000
    await expect(relay.pendingFor(HASH, auth(owner, 'poll', HASH))).resolves.toEqual([]) // registered just now: seen at once
    const n = lookups()
    clock.t += 1000
    await relay.pendingFor(HASH, auth(owner, 'poll', HASH))
    expect(lookups()).toBe(n) // cached
    keys = [Keypair.random().publicKey()] // card moved to a new owner
    clock.t += 31_000
    await expect(relay.pendingFor(HASH, auth(owner, 'poll', HASH))).rejects.toMatchObject({ status: 403 })
  })
})

describe('rate limits (M1)', () => {
  it('keys IPv6 by /64 and IPv4-mapped addresses as IPv4', () => {
    expect(rateKeyForIp('2001:db8:1:2:aaaa::1')).toBe(rateKeyForIp('2001:db8:1:2:ffff:ffff:ffff:ffff'))
    expect(rateKeyForIp('2001:db8:1:2::1')).not.toBe(rateKeyForIp('2001:db8:1:3::1'))
    expect(rateKeyForIp('::ffff:203.0.113.7')).toBe('203.0.113.7')
    expect(rateKeyForIp('203.0.113.7')).toBe('203.0.113.7')
  })

  it('drops idle buckets and stays under its cap', () => {
    let t = 0
    const rl = new RateLimiter(() => t, 100)
    for (let i = 0; i < 50; i++) rl.take(`k${i}`, 10)
    expect(rl.size).toBe(50)
    t += 61_000
    rl.take('fresh', 10)
    expect(rl.size).toBe(1)
    for (let i = 0; i < 500; i++) rl.take(`x${i}`, 10)
    expect(rl.size).toBeLessThanOrEqual(100)
  })

  it('a group-wide limit stops many clients together', async () => {
    const relay = new PaymentRelay({ networkPassphrase: TESTNET.networkPassphrase, getDeviceSigners: async () => [] })
    const server = createServer(createApp({
      client: { config: TESTNET } as NoirApiClient, keys: new KeyStore([]), hub: new WebhookHub({ watch: () => () => {} }),
      limiter: new RateLimiter(), defaultRateLimit: 100, relay, trustProxyHops: 1,
      routeLimits: { relayPerClient: 100, relayGlobal: 3 },
    }))
    await new Promise<void>((r) => server.listen(0, r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const codes: number[] = []
    for (let i = 0; i < 5; i++) {
      codes.push((await fetch(`${base}/v1/relay/requests/${'0'.repeat(32)}`, { headers: { 'X-Forwarded-For': `198.51.${i}.1` } })).status)
    }
    server.close()
    expect(codes).toEqual([404, 404, 404, 429, 429])
  })
})

describe('webhook targets (M4)', () => {
  it('knows the private and reserved ranges', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '100.64.0.1', '172.16.0.1', '192.168.1.1', '192.0.0.8',
      '198.18.0.1', '198.19.255.255', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00:ec2::254',
      'fc00::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '64:ff9b::8.8.8.8', '2002:a00:1::1', '2001::1', 'ff02::1', 'not-an-ip']) {
      expect(isPrivateIp(ip), ip).toBe(true)
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111', '::ffff:8.8.8.8']) expect(isPrivateIp(ip), ip).toBe(false)
  })

  it('refuses a public-looking name that resolves to a private address', async () => {
    const url = new URL('https://hooks.example/x')
    await expect(resolveWebhookTarget(url, async () => [{ address: '169.254.169.254', family: 4 }])).rejects.toThrow(/non-public/)
    // One bad record among good ones is enough to refuse.
    await expect(resolveWebhookTarget(url, async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }])).rejects.toThrow()
    await expect(resolveWebhookTarget(url, async () => [{ address: '8.8.8.8', family: 4 }])).resolves.toEqual({ address: '8.8.8.8', family: 4 })
  })

  it('checks DNS at delivery time and connects to the checked address', async () => {
    let answer = '93.184.215.14'
    const posted: string[] = []
    const post: PostToAddress = async (_u, addr) => { posted.push(addr.address); return 200 }
    const hub = new WebhookHub({ watch: () => () => {} }, { resolve: async () => [{ address: answer, family: 4 }], post, sleep: async () => {} })
    const sub = hub.create('k1', { url: 'https://hooks.example/x' })
    const ev = { id: 'e1', type: 'payment.authorized' } as unknown as NoirEvent
    await expect(hub.deliver(sub, ev)).resolves.toBe('delivered')
    answer = '127.0.0.1' // the name was re-pointed after registration
    await expect(hub.deliver(sub, ev)).resolves.toBe('refused')
    expect(posted).toEqual(['93.184.215.14'])
  })

  it('caps webhooks per key', async () => {
    const k = generateKey('w', ['webhooks'])
    const hub = new WebhookHub({ watch: () => () => {} })
    const server = createServer(createApp({
      client: { config: TESTNET } as NoirApiClient, keys: new KeyStore([k.record]), hub, limiter: new RateLimiter(), defaultRateLimit: 1000,
    }))
    await new Promise<void>((r) => server.listen(0, r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const add = () => fetch(`${base}/v1/webhooks`, { method: 'POST', headers: { Authorization: `Bearer ${k.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://hooks.example/x' }) })
    for (let i = 0; i < MAX_WEBHOOKS_PER_KEY; i++) expect((await add()).status).toBe(200)
    const over = await add()
    server.close()
    expect(over.status).toBe(409)
  })
})

describe('gateway errors and bodies (L4, H2)', () => {
  let server: Server
  let base: string
  const logged: unknown[] = []
  const k = generateKey('r', ['read'])
  beforeAll(async () => {
    const client = {
      config: TESTNET,
      getDeviceOwner: async () => { throw new Error('connect ECONNREFUSED 10.0.0.7:8000 (secret-rpc.internal)') },
      getPolicy: async () => null, getEscrowBalance: async () => 0n,
    } as unknown as NoirApiClient
    server = createServer(createApp({
      client, keys: new KeyStore([k.record]), hub: new WebhookHub({ watch: () => () => {} }), limiter: new RateLimiter(), defaultRateLimit: 1000,
      relay: new PaymentRelay({ networkPassphrase: TESTNET.networkPassphrase, getDeviceSigners: async () => [] }),
      logError: (_w, e) => logged.push(e),
    }))
    await new Promise<void>((r) => server.listen(0, r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => server.close())

  it('returns a generic 502 and logs the upstream detail', async () => {
    const res = await fetch(`${base}/v1/devices/${HASH}`, { headers: { Authorization: `Bearer ${k.key}` } })
    expect(res.status).toBe(502)
    const text = await res.text()
    expect(text).not.toMatch(/ECONNREFUSED|internal|10\.0\.0\.7/)
    expect(String((logged.at(-1) as Error).message)).toMatch(/ECONNREFUSED/)
  })

  it('a malformed % escape is a 400, not a 500', async () => {
    expect((await fetch(`${base}/v1/devices/%E0%A4%A`, { headers: { Authorization: `Bearer ${k.key}` } })).status).toBe(400)
    expect((await fetch(`${base}/v1/relay/devices/%E0%A4%A/requests`)).status).toBe(400)
  })

  it('caps relay bodies at 2 KB', async () => {
    const res = await fetch(`${base}/v1/relay/requests`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pad: 'x'.repeat(3000) }) })
    expect(res.status).toBe(413)
  })

  it('Gaian errors keep their code but not Gaian’s text', () => {
    const logs: unknown[] = []
    const e = bridgeErrorFrom(new GaianError(403, 'ERR_KYC_REQUIRED', 'user 123 at tenant abc must finish KYC'), (_w, x) => logs.push(x))
    expect(e).toMatchObject({ status: 403, code: 'gaian_ERR_KYC_REQUIRED' })
    expect(e.message).not.toMatch(/tenant|123/)
    expect(String(logs[0])).toMatch(/tenant abc/)
    expect(bridgeErrorFrom(new GaianError(500, 'x', 'stack trace…'))).toMatchObject({ status: 502 })
    expect(bridgeErrorFrom(new Error('getaddrinfo ENOTFOUND'))).toMatchObject({ status: 502, message: expect.not.stringMatching(/ENOTFOUND/) })
  })
})

describe('Gaian account limits and replay (M3, L2)', () => {
  let users = 0
  const fakeFetch: typeof fetch = async (input) => {
    const p = new URL(String(input)).pathname
    const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 })
    if (p.startsWith('/api/v2/users/wallet/')) return new Response('{}', { status: 404 })
    if (p === '/api/v2/users') return ok({ userId: `u${++users}` })
    if (/\/wallets$/.test(p)) return new Response('{"address":"G","isPrimary":true}', { status: 200 })
    if (/\/markets$/.test(p)) return ok({ markets: {} })
    return new Response('nope', { status: 500 })
  }
  const bridge = new GaianBridge({
    client: new GaianClient({ baseUrl: 'https://sandbox.gaian.network', apiKey: 'k', secret: 's', fetch: fakeFetch }),
    accountLimits: { perWalletPerHour: 2, newUsersPerHour: 3 },
  })
  const call = (kp: Keypair, at = Date.now()) => {
    const headers = Object.fromEntries(Object.entries(relayAuthHeaders(kp.secret(), 'gaian', requestAuthSubject('POST', '/v1/gaian/account', '{}'), at)).map(([a, b]) => [a.toLowerCase(), b]))
    return mockReq(headers, '{}')
  }
  const handle = (req: IncomingMessage) => bridge.handle(req, new URL('http://x/v1/gaian/account')).then(() => 200, (e) => bridgeErrorFrom(e).status)

  it('the same signed request twice is a replay', async () => {
    const kp = Keypair.random()
    const t = Date.now()
    expect(await handle(call(kp, t))).toBe(200)
    expect(await handle(call(kp, t))).toBe(401)
  })

  it('limits account calls per wallet and new Gaian users overall', async () => {
    const kp = Keypair.random()
    const t = Date.now()
    expect(await handle(call(kp, t + 1000))).toBe(200)
    expect(await handle(call(kp, t + 2000))).toBe(200)
    expect(await handle(call(kp, t + 3000))).toBe(429) // 2 per hour for this wallet
    // Users created so far: 2. The third new wallet is the last one allowed this hour.
    expect(await handle(call(Keypair.random()))).toBe(200)
    expect(await handle(call(Keypair.random()))).toBe(429)
    expect(users).toBe(3)
  })
})

function mockReq(headers: Record<string, string>, body: string): IncomingMessage {
  const listeners: Record<string, ((x?: unknown) => void)[]> = {}
  const req = {
    method: 'POST', headers,
    on(ev: string, fn: (x?: unknown) => void) {
      (listeners[ev] ??= []).push(fn)
      if (ev === 'end') queueMicrotask(() => { listeners.data?.forEach((f) => f(Buffer.from(body))); fn() })
      return req
    },
    destroy() {},
  }
  return req as unknown as IncomingMessage
}
