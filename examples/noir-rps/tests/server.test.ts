import type { RequestListener, Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

// server/main.ts listens on a fixed port and talks to Testnet; here its real
// handler runs on a free port with no network.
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
vi.mock('../src/stellar.js', () => ({
  NETWORK_PASSPHRASE: 'test', horizon: {}, buildPayment: vi.fn(), friendbot: vi.fn(), submit: vi.fn(), xlmBalance: async () => 10_000_000n,
}))

let port = 0
const escaped: unknown[] = []
const onEscaped = (e: unknown) => { escaped.push(e) }

beforeAll(async () => {
  vi.stubEnv('HOUSE_SECRET', Keypair.random().secret())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  process.on('unhandledRejection', onEscaped)
  await import('../server/main')
  if (!state.server.listening) await new Promise((r) => state.server.once('listening', r))
  port = (state.server.address() as AddressInfo).port
})
afterAll(() => {
  process.off('unhandledRejection', onEscaped)
  state.server.closeAllConnections()
  state.server.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

beforeEach(() => { escaped.length = 0 })

/** Sends raw bytes; resolves with the reply's status line, or '' if none came. */
const raw = (text: string, leaveAfterMs = 2000) => new Promise<string>((resolve) => {
  let out = ''
  const s = connect(port, '127.0.0.1', () => { s.write(text) })
  s.on('data', (d) => { out += d; s.destroy() })
  s.on('error', () => {})
  s.on('close', () => resolve(out.split('\r\n')[0]))
  setTimeout(() => s.destroy(), leaveAfterMs)
})
const round = async () => (await fetch(`http://127.0.0.1:${port}/api/round`)).status

describe('house server', () => {
  it.each(['//', '/\\', 'http://['])('answers 400 to the unreadable address %s', async (target) => {
    expect(await raw(`GET ${target} HTTP/1.1\r\nHost: x\r\n\r\n`)).toBe('HTTP/1.1 400 Bad Request')
    expect(escaped).toEqual([])
    expect(await round()).toBe(200)
  })

  it('keeps serving when a client leaves before its body is complete', async () => {
    await raw('POST /api/play HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\n{"roundId":', 100)
    await new Promise((r) => setTimeout(r, 200))
    expect(escaped).toEqual([])
    expect(await round()).toBe(200)
  })

  it('answers ordinary requests as before', async () => {
    const get = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${p}`, init).then((r) => r.status)
    expect(await get('/api/house')).toBe(200)
    expect(await get('/api/none')).toBe(404)
    expect(await get('/none')).toBe(404)
    expect(await get('/api/play', { method: 'POST', body: 'x' })).toBe(400)
    expect(await get('/api/play', { method: 'POST', body: '{"roundId":"a","txHash":"b"}' })).toBe(400)
    expect(escaped).toEqual([])
  })
})
