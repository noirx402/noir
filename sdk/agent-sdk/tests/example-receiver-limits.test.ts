import { request, type RequestListener, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { signWebhookBody, SIGNATURE_HEADER } from '../src/index.js'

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
const LIMIT = 64 * 1024
let port = 0
const escaped: unknown[] = []
const onEscaped = (e: unknown) => { escaped.push(e) }

beforeAll(async () => {
  vi.stubEnv('NOIR_WEBHOOK_SECRET', SECRET)
  vi.stubEnv('MERCHANT', '')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  process.on('unhandledRejection', onEscaped)
  await import('../examples/webhook-receiver.js')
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

async function post(body: string) {
  const headers = { [SIGNATURE_HEADER]: await signWebhookBody(SECRET, body) }
  return (await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body, headers })).status
}
/** A signed body of exactly `size` bytes. */
const sized = (size: number) => {
  const empty = JSON.stringify({ event: { id: 'x', type: 'escrow.swept', pad: '' } })
  return empty.replace('"pad":""', `"pad":"${'a'.repeat(size - empty.length)}"`)
}

describe('webhook receiver example, unusual requests', () => {
  it('says at start that no order is marked paid without MERCHANT', () => {
    expect(console.warn).toHaveBeenCalledTimes(1)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('MERCHANT is not set'))
  })

  it('keeps serving when a client leaves before its body is complete', async () => {
    await new Promise<void>((resolve) => {
      const s = connect(port, '127.0.0.1', () => {
        s.write('POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\npart')
        setTimeout(() => { s.destroy(); resolve() }, 100)
      })
    })
    await new Promise((r) => setTimeout(r, 200))
    expect(escaped).toEqual([])
    expect(await post(sized(200))).toBe(204)
  })

  it('takes a body of 64 KB and answers 413 to a larger one', async () => {
    expect(await post(sized(LIMIT))).toBe(204)
    expect(await post(sized(LIMIT + 1))).toBe(413)
  })

  it('answers 413 without waiting for the rest of an unfinished body', async () => {
    const status = await new Promise((resolve, reject) => {
      const req = request({ port, host: '127.0.0.1', method: 'POST' }, (res) => { resolve(res.statusCode); req.destroy() })
      req.on('error', reject)
      req.write('a'.repeat(LIMIT + 1)) // chunked, and never ended
      setTimeout(() => { resolve('no answer'); req.destroy() }, 3000)
    })
    expect(status).toBe(413)
  })

  it('answers 500 when an event cannot be handled, so the delivery is retried', async () => {
    expect(await post('not json')).toBe(500)
    expect(await post('{}')).toBe(500)
    expect(escaped).toEqual([])
  })
})
