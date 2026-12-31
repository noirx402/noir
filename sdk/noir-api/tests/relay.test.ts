import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Keypair } from '@stellar/stellar-sdk'
import {
  TESTNET, createPaymentRequest, signPaymentRequest, relayAuthHeaders, deriveCardKeys, makeSunMessage, type SignedPaymentRequest,
} from '@noirx402/agent-sdk'
import { createApp, type NoirApiClient } from '../src/app.js'
import { KeyStore } from '../src/keys.js'
import { RateLimiter } from '../src/ratelimit.js'
import { WebhookHub } from '../src/webhooks.js'
import { PaymentRelay, RelayError } from '../src/relay.js'

const HASH = 'cd'.repeat(32)
const owner = Keypair.random()
const merchant = Keypair.random()
const stranger = Keypair.random()
const agentKp = Keypair.random()
const asset = TESTNET.contracts.paymentEscrow // any C… address works as the token here

let server: Server
let base: string
let clock = Date.now()

beforeAll(async () => {
  const relay = new PaymentRelay({
    networkPassphrase: TESTNET.networkPassphrase,
    getDeviceSigners: async (h) => (h === HASH ? [owner.publicKey(), agentKp.publicKey()] : []),
    now: () => clock,
  })
  server = createServer(createApp({
    client: { config: TESTNET } as NoirApiClient,
    keys: new KeyStore([]),
    hub: new WebhookHub({ watch: () => () => {} }),
    limiter: new RateLimiter(),
    defaultRateLimit: 1000,
    relay,
  }))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

const json = { 'Content-Type': 'application/json' }
const request = (amount = 10_000_000n): SignedPaymentRequest =>
  signPaymentRequest(createPaymentRequest({
    network: TESTNET.networkPassphrase, deviceHash: HASH, merchant: merchant.publicKey(), asset, amount, label: 'Shop', now: clock,
  }), merchant.secret())
const submit = (s: SignedPaymentRequest) => fetch(`${base}/v1/relay/requests`, { method: 'POST', headers: json, body: JSON.stringify(s) })
const poll = (kp: Keypair, hash = HASH) =>
  fetch(`${base}/v1/relay/devices/${hash}/requests`, { headers: relayAuthHeaders(kp.secret(), 'poll', hash, clock) })
const answer = (kp: Keypair, id: string, body: unknown) =>
  fetch(`${base}/v1/relay/requests/${id}/result`, { method: 'POST', headers: { ...json, ...relayAuthHeaders(kp.secret(), 'result', id, clock) }, body: JSON.stringify(body) })

describe('payment-request relay', () => {
  it('carries a request from merchant to owner and the result back, with no API key', async () => {
    const signed = request()
    const res = await submit(signed)
    expect(res.status).toBe(200)
    const { id } = await res.json()
    expect(id).toMatch(/^[0-9a-f]{32}$/)

    const listed = await (await poll(owner)).json()
    expect(listed.requests).toHaveLength(1)
    expect(listed.requests[0].signed).toEqual(signed) // forwarded untouched

    expect((await (await fetch(`${base}/v1/relay/requests/${id}`)).json()).status).toBe('pending')
    expect((await answer(owner, id, { status: 'paid', txHash: 'a'.repeat(64) })).status).toBe(200)
    const done = await (await fetch(`${base}/v1/relay/requests/${id}`)).json()
    expect([done.status, done.txHash]).toEqual(['paid', 'a'.repeat(64)])
    clock += 1000 // each signed poll is good once: the phone signs a fresh timestamp
    expect((await (await poll(owner)).json()).requests).toHaveLength(0)
    // Settled once only.
    expect((await answer(owner, id, { status: 'declined' })).status).toBe(409)
  })

  it('refuses a tampered, unsigned or replayed request', async () => {
    const signed = request()
    expect((await submit({ ...signed, request: { ...signed.request, amount: '999' } })).status).toBe(400)
    expect((await submit({ ...signed, signature: '' })).status).toBe(400)
    expect((await submit(signed)).status).toBe(200)
    const again = await submit(signed)
    expect(again.status).toBe(400)
    expect((await again.json()).error.code).toBe('request_replayed')
  })

  it('only the card owner can list or answer requests', async () => {
    const { id } = await (await submit(request())).json()
    expect((await poll(stranger)).status).toBe(403)
    expect((await fetch(`${base}/v1/relay/devices/${HASH}/requests`)).status).toBe(401)
    expect((await answer(stranger, id, { status: 'declined' })).status).toBe(403)
    // A signature for another card or action doesn't carry over.
    const pollHeaders = relayAuthHeaders(owner.secret(), 'poll', HASH, clock)
    expect((await fetch(`${base}/v1/relay/requests/${id}/result`, { method: 'POST', headers: { ...json, ...pollHeaders }, body: '{"status":"declined"}' })).status).toBe(401)
    expect((await answer(owner, id, { status: 'declined', reason: 'Not me' })).status).toBe(200)
    expect((await (await fetch(`${base}/v1/relay/requests/${id}`)).json())).toMatchObject({ status: 'declined', reason: 'Not me' })
  })

  it('expires requests after their minute', async () => {
    const { id } = await (await submit(request())).json()
    clock += 61_000
    expect((await (await fetch(`${base}/v1/relay/requests/${id}`)).json()).status).toBe('expired')
    expect((await (await poll(owner)).json()).requests).toHaveLength(0)
    clock += 5 * 60_000
    expect((await fetch(`${base}/v1/relay/requests/${id}`)).status).toBe(404)
  })

  it('the card’s agent key may poll and answer too', async () => {
    const { id } = await (await submit(request())).json()
    expect((await (await poll(agentKp)).json()).requests.map((r: { id: string }) => r.id)).toContain(id)
    expect((await answer(agentKp, id, { status: 'paid', txHash: 'b'.repeat(64) })).status).toBe(200)
  })

  it('rejects a stale owner signature', async () => {
    const old = relayAuthHeaders(owner.secret(), 'poll', HASH, clock - 120_000)
    expect((await fetch(`${base}/v1/relay/devices/${HASH}/requests`, { headers: old })).status).toBe(401)
  })

  it('passes a sealed card PIN on to the owner, and only a well-formed one', async () => {
    clock += 1000
    const pin = { v: 1, epk: '1a'.repeat(32), nonce: '2b'.repeat(24), ct: '3c'.repeat(22) }
    const post = (body: unknown) => fetch(`${base}/v1/relay/requests`, { method: 'POST', headers: json, body: JSON.stringify(body) })
    expect((await post({ ...request(), pin: { ...pin, ct: 'zz' } })).status).toBe(400)
    expect((await post({ ...request(), pin: { ...pin, v: 2 } })).status).toBe(400)
    expect((await post({ ...request(), pin: 'x' })).status).toBe(400)

    const { id } = await (await post({ ...request(), pin: { ...pin, extra: 'dropped' } })).json()
    const listed = (await (await poll(owner)).json()).requests as { id: string; pin?: unknown }[]
    expect(listed.find((r) => r.id === id)?.pin).toEqual(pin) // copied field by field: extra keys don't travel
    expect((await answer(owner, id, { status: 'declined', reason: 'Wrong PIN' })).status).toBe(200)
  })
})

describe('relay: NTAG 424 DNA tap proofs (Sprint 2, week 3)', () => {
  const SUN_CARD = 'ef'.repeat(32)
  const PLAIN_CARD = '12'.repeat(32)
  const uid = '04a1b2c3d4e5f6'
  const cardKeys = deriveCardKeys('0f'.repeat(16), uid)
  let now = Date.now()
  let registryUp = true
  const relay = new PaymentRelay({
    networkPassphrase: TESTNET.networkPassphrase,
    getDeviceSigners: async () => [owner.publicKey()],
    requiresSun: async (h) => {
      if (!registryUp) throw new Error('rpc down')
      return h === SUN_CARD
    },
    now: () => now,
  })
  const req = (deviceHash: string, sun?: { picc: string; cmac: string }) =>
    signPaymentRequest(createPaymentRequest({
      network: TESTNET.networkPassphrase, deviceHash, merchant: merchant.publicKey(), asset, amount: 1_000_000n, sun, now,
    }), merchant.secret())
  const code = async (p: Promise<unknown>) => { try { await p; return 'ok' } catch (e) { return (e as RelayError).code } }

  it('accepts a genuine tap proof for a SUN card', async () => {
    expect(await code(relay.submit(req(SUN_CARD, makeSunMessage(cardKeys, uid, 1))))).toBe('ok')
  })
  it('refuses a SUN card request with no tap proof (UID copied onto a plain tag)', async () => {
    expect(await code(relay.submit(req(SUN_CARD)))).toBe('sun_required')
  })
  it('refuses the same tap proof twice, in a new signed request (replayed tap)', async () => {
    const tap = makeSunMessage(cardKeys, uid, 2)
    expect(await code(relay.submit(req(SUN_CARD, tap)))).toBe('ok')
    expect(await code(relay.submit(req(SUN_CARD, tap)))).toBe('sun_replayed')
    // still remembered weeks later
    now += 20 * 24 * 60 * 60_000
    expect(await code(relay.submit(req(SUN_CARD, tap)))).toBe('sun_replayed')
  })
  it('still takes plain NTAG21x cards without a proof', async () => {
    expect(await code(relay.submit(req(PLAIN_CARD)))).toBe('ok')
  })
  it('fails closed when the registry cannot be read', async () => {
    registryUp = false
    expect(await code(relay.submit(req('34'.repeat(32))))).toBe('registry_unavailable')
    registryUp = true
  })
})
