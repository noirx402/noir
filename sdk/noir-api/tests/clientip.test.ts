import { describe, it, expect } from 'vitest'
import type { IncomingMessage } from 'node:http'
import { clientIp } from '../src/app.js'

const req = (xff: string | undefined, socket = '10.0.0.5') =>
  ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: socket } }) as unknown as IncomingMessage

describe('clientIp (rate-limit key)', () => {
  it('uses the socket address when no proxy is trusted, ignoring X-Forwarded-For', () => {
    expect(clientIp(req('1.2.3.4'), 0)).toBe('10.0.0.5')
  })

  it('behind one load balancer, uses the address the balancer appended', () => {
    expect(clientIp(req('203.0.113.7'), 1)).toBe('203.0.113.7')
  })

  it("can't be spoofed: entries a client adds itself are ignored", () => {
    // Client sends "X-Forwarded-For: 6.6.6.6"; the balancer appends the real address.
    expect(clientIp(req('6.6.6.6, 203.0.113.7'), 1)).toBe('203.0.113.7')
  })

  it('falls back to the socket when the header is missing or too short', () => {
    expect(clientIp(req(undefined), 1)).toBe('10.0.0.5')
    expect(clientIp(req('203.0.113.7'), 2)).toBe('10.0.0.5')
  })
})
