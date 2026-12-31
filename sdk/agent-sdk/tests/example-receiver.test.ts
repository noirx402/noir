import type { RequestListener, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { signWebhookBody, SIGNATURE_HEADER, TESTNET } from '../src/index.js'

// The example listens on a fixed port; here its real handler runs on a free one.
const { state } = vi.hoisted(() => ({ state: {} as { server: Server } }))
vi.mock('node:http', async (original) => {
  const http = await original<typeof import('node:http')>()
  return {
    ...http,
    createServer: (handler: RequestListener) => {
      state.server = http.createServer(handler)
      const listen = state.server.listen.bind(state.server) as (port: number, host: string) => Server
      state.server.listen = (() => listen(0, '127.0.0.1')) as unknown as Server['listen']
      return state.server
    },
  }
})

const SECRET = 'receiver-secret'
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const shop = Keypair.random().publicKey()
const lines: string[] = []
let url = ''

beforeAll(async () => {
  vi.stubEnv('NOIR_WEBHOOK_SECRET', SECRET)
  vi.stubEnv('MERCHANT', shop)
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')) })
  await import('../examples/webhook-receiver.js')
  if (!state.server.listening) await new Promise((r) => state.server.once('listening', r))
  url = `http://127.0.0.1:${(state.server.address() as AddressInfo).port}/`
})
afterAll(() => { state.server.close(); vi.unstubAllEnvs(); vi.restoreAllMocks() })
beforeEach(() => { lines.length = 0 })

let n = 0
const event = (over: Record<string, unknown> = {}) => ({
  id: `event-${++n}`, type: 'payment.authorized', merchant: shop, amount: '25000000', token: XLM, txHash: 'f'.repeat(64), ...over,
})
async function post(e: unknown) {
  const body = JSON.stringify({ event: e })
  const res = await fetch(url, { method: 'POST', body, headers: { [SIGNATURE_HEADER]: await signWebhookBody(SECRET, body) } })
  return res.status
}
const paid = () => lines.filter((l) => l.startsWith('paid:'))

describe('webhook receiver example', () => {
  it('logs every event, but marks an order paid only for our address, token and exact price', async () => {
    const others = [
      event({ token: TESTNET.contracts.deviceRegistry }), event({ token: undefined }), event({ amount: '24999999' }),
      event({ merchant: Keypair.random().publicKey() }), event({ type: 'payment.claimed' }), event({ type: 'escrow.funded', merchant: undefined }),
    ]
    for (const e of others) expect(await post(e)).toBe(204)
    expect(lines).toHaveLength(others.length)
    expect(paid()).toEqual([])
  })

  it('accepts payment.authorized and payment.paid, each event once', async () => {
    const authorized = event()
    expect(await post(authorized)).toBe(204)
    expect(await post(authorized)).toBe(204)
    expect(paid()).toHaveLength(1)
    // payment.paid names the payee `recipient`.
    expect(await post(event({ type: 'payment.paid', merchant: undefined, recipient: shop, amount: '10000000' }))).toBe(204)
    expect(paid()).toHaveLength(2)
  })

  it('marks an order paid once', async () => {
    expect(await post(event())).toBe(204)
    expect(paid()).toEqual([])
  })
})
