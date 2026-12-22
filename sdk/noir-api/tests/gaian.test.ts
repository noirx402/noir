import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHmac } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { relayAuthHeaders, requestAuthSubject } from '@noirx402/agent-sdk'
import { canonicalJson, gaianSignature, GaianClient } from '../src/gaian.js'
import { GaianBridge } from '../src/gaianRoutes.js'
import { createApp } from '../src/app.js'
import { KeyStore } from '../src/keys.js'
import { RateLimiter } from '../src/ratelimit.js'
import { WebhookHub } from '../src/webhooks.js'

describe('Gaian request signing', () => {
  it('canonical JSON sorts keys and drops spaces', () => {
    expect(canonicalJson({ quoteId: 'q', amount: 5, a: { z: 1, b: [2, { y: 1, x: 2 }] } }))
      .toBe('{"a":{"b":[2,{"x":2,"y":1}],"z":1},"amount":5,"quoteId":"q"}')
  })
  it('follows Gaian’s recipe: base64url with + and / swapped, padding kept', () => {
    const msg = 'gaian_pub_1' + 'POST' + '/api/v2/quote' + '' + '{"a":1}' + '1700000000'
    const expected = createHmac('sha256', 's3cret').update(msg).digest('base64').replace(/\+/g, '-').replace(/\//g, '_')
    expect(gaianSignature('s3cret', 'gaian_pub_1', 'post', '/api/v2/quote', '', '{"a":1}', 1_700_000_000)).toBe(expected)
    expect(expected.endsWith('=')).toBe(true)
  })
})

// A fake Gaian: records calls and answers like the v2 API.
const calls: { method: string; path: string; headers: Record<string, string>; body: string }[] = []
const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input))
  const body = (init?.body as string) ?? ''
  calls.push({ method: init!.method!, path: url.pathname, headers: init!.headers as Record<string, string>, body })
  const ok = (data: unknown) => new Response(JSON.stringify({ success: true, requestId: 'r', data }), { status: 200 })
  const p = url.pathname
  if (p.startsWith('/api/v2/users/wallet/')) return new Response(JSON.stringify({ message: 'user not found' }), { status: 404 })
  if (p === '/api/v2/users') return ok({ userId: `usr_${calls.length}` })
  if (/\/wallets$/.test(p)) return new Response(JSON.stringify({ address: JSON.parse(body).address, chain: 'stellar', isPrimary: true }), { status: 200 })
  if (/\/markets$/.test(p)) return ok({ markets: { PH: { status: 'APPROVED' } } })
  if (p === '/api/v2/quote') return ok({ quoteId: `qt_${calls.length}`, fiatAmount: 100, fiatCurrency: 'PHP', settlementAmount: '1.750000', settlementCurrency: 'USDC', exchangeRate: '57.1', expiresAt: '2030-01-01T00:00:00Z' })
  if (p === '/api/v2/orders') return ok({ orderId: `ord_00000000000${calls.length}`, status: 1, statusLabel: 'awaiting_deposit', depositAddress: 'G…', encodedTransaction: 'AAAA', expiresAt: '2030-01-01T00:00:00Z', memo: 'abc', settlementAmount: '1.750000', settlementCurrency: 'USDC', tokenAddress: 'USDC:G…' })
  if (/\/verify$/.test(p)) return ok({ orderId: p.split('/')[4], status: 1, statusLabel: 'verified', transactionHash: JSON.parse(body).transactionHash })
  if (p.startsWith('/api/v2/orders/')) return ok({ orderId: p.split('/')[4], status: 10, statusLabel: 'completed' })
  if (p === '/api/v2/parseQr') return new Response(JSON.stringify({ success: false, requestId: 'r', error: { code: 'QR_INVALID', message: 'bad qr' } }), { status: 400 })
  return new Response('nope', { status: 500 })
}

const alice = Keypair.random()
const bob = Keypair.random()
let server: Server
let base: string

beforeAll(async () => {
  const gaian = new GaianBridge({ client: new GaianClient({ baseUrl: 'https://sandbox.gaian.network', apiKey: 'gaian_pub_test', secret: 'sec', fetch: fakeFetch }), defaultCountry: 'PH' })
  server = createServer(createApp({
    client: {} as never, hub: new WebhookHub({ watch: () => () => {} }), keys: new KeyStore([]),
    limiter: new RateLimiter(), defaultRateLimit: 100, gaian,
  }))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })

async function as(kp: Keypair, method: 'GET' | 'POST', path: string, body?: unknown, tamper?: (h: Record<string, string>) => void, at = Date.now()) {
  const raw = body === undefined ? '' : JSON.stringify(body)
  const headers = relayAuthHeaders(kp.secret(), 'gaian', requestAuthSubject(method, path, raw), at)
  tamper?.(headers)
  const res = await fetch(base + path, { method, headers: { ...headers, ...(raw ? { 'Content-Type': 'application/json' } : {}) }, body: raw || undefined })
  return { status: res.status, json: await res.json() as any }
}

describe('/v1/gaian bridge', () => {
  it('sets up a Gaian user for the wallet and links it, once', async () => {
    const r = await as(alice, 'POST', '/v1/gaian/account', {})
    expect(r.status).toBe(200)
    expect(r.json.markets.PH.status).toBe('APPROVED')
    const linked = calls.find((c) => c.path.endsWith('/wallets'))!
    expect(JSON.parse(linked.body)).toEqual({ address: alice.publicKey(), chain: 'stellar' })
    // Every Gaian call is HMAC-signed with the tenant key, with a request id.
    expect(linked.headers['X-Gaian-Key']).toBe('gaian_pub_test')
    expect(linked.headers['X-Gaian-Signature']).toBe(gaianSignature('sec', 'gaian_pub_test', 'POST', linked.path, '', linked.body, Number(linked.headers['X-Gaian-Timestamp'])))
    expect(linked.headers['X-Request-ID']).toMatch(/^[0-9a-f-]{36}$/)
    const users = calls.filter((c) => c.path === '/api/v2/users').length
    // Signed a second later: the same signature twice would be a replay.
    expect((await as(alice, 'POST', '/v1/gaian/account', {}, undefined, Date.now() + 1000)).status).toBe(200)
    expect(calls.filter((c) => c.path === '/api/v2/users').length).toBe(users)
  })

  it('quotes for the signing wallet as payer, then orders, verifies and reads status', async () => {
    const q = await as(alice, 'POST', '/v1/gaian/quote', { qrString: '000201…', amount: 100 })
    expect(q.status).toBe(200)
    const sent = JSON.parse(calls.at(-1)!.body)
    expect(sent).toMatchObject({ fromAddress: alice.publicKey(), chainId: 148, settlementCurrency: 'USDC', country: 'PH', amount: 100 })
    const o = await as(alice, 'POST', '/v1/gaian/orders', { quoteId: q.json.quoteId })
    expect(o.status).toBe(200)
    expect(JSON.parse(calls.at(-1)!.body)).toEqual({ quoteId: q.json.quoteId, sourceAsset: 'XLM' })
    const hash = 'a'.repeat(64)
    const v = await as(alice, 'POST', `/v1/gaian/orders/${o.json.orderId}/verify`, { transactionHash: hash })
    expect(v.json).toMatchObject({ status: 1, transactionHash: hash })
    const s = await as(alice, 'GET', `/v1/gaian/orders/${o.json.orderId}`)
    expect(s.json).toMatchObject({ status: 10, terminal: true })

    // Bob can't see or act on Alice's quote or order.
    expect((await as(bob, 'GET', `/v1/gaian/orders/${o.json.orderId}`)).status).toBe(404)
    expect((await as(bob, 'POST', `/v1/gaian/orders/${o.json.orderId}/verify`, { transactionHash: hash })).status).toBe(404)
  })

  it('refuses a quote before the wallet has a Gaian account', async () => {
    const r = await as(Keypair.random(), 'POST', '/v1/gaian/quote', { qrString: 'x', amount: 1 })
    expect(r.status).toBe(409)
  })

  it('needs the wallet’s signature over this exact request', async () => {
    expect((await fetch(`${base}/v1/gaian/account`, { method: 'POST', body: '{}' })).status).toBe(401)
    // A valid signature for a different body is refused.
    const raw = JSON.stringify({ quoteId: 'qt_1' })
    const headers = relayAuthHeaders(alice.secret(), 'gaian', requestAuthSubject('POST', '/v1/gaian/orders', raw))
    const res = await fetch(`${base}/v1/gaian/orders`, { method: 'POST', headers, body: JSON.stringify({ quoteId: 'qt_2' }) })
    expect(res.status).toBe(401)
    // Someone else's address in X-Noir-Owner with Alice's signature.
    expect((await as(alice, 'POST', '/v1/gaian/account', {}, (h) => { h['X-Noir-Owner'] = bob.publicKey() })).status).toBe(401)
    // An old timestamp.
    const old = relayAuthHeaders(alice.secret(), 'gaian', requestAuthSubject('POST', '/v1/gaian/account', '{}'), Date.now() - 120_000)
    expect((await fetch(`${base}/v1/gaian/account`, { method: 'POST', headers: old, body: '{}' })).status).toBe(401)
  })
})
