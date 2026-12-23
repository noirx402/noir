import { isIP } from 'node:net'
import { expandIpv6 } from './ip.js'

/**
 * Token bucket per key: `limit` requests per `windowMs` (a minute unless
 * set), refilled continuously, so a client can burst up to the limit and then
 * settles at the steady rate.
 *
 * Buckets are bounded: one that has been idle for a full window is full again,
 * so dropping it changes nothing, and those go first. Past `maxBuckets` the
 * least recently used bucket is dropped too.
 */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number; windowMs: number }>()
  private lastSweep = 0

  constructor(private now: () => number = Date.now, private readonly maxBuckets = 100_000) {}

  get size() { return this.buckets.size }

  /** Takes one token. `retryAfterSec` is set when there are none left. */
  take(key: string, perMinute: number, windowMs = 60_000): { ok: boolean; remaining: number; retryAfterSec?: number } {
    const t = this.now()
    this.sweep(t)
    const ratePerMs = perMinute / windowMs
    const b = this.buckets.get(key) ?? { tokens: perMinute, at: t, windowMs }
    b.tokens = Math.min(perMinute, b.tokens + (t - b.at) * ratePerMs)
    b.at = t
    b.windowMs = windowMs
    // Re-insert so Map order is least-recently-used first.
    this.buckets.delete(key)
    this.buckets.set(key, b)
    if (this.buckets.size > this.maxBuckets) {
      const oldest = this.buckets.keys().next().value
      if (oldest !== undefined) this.buckets.delete(oldest)
    }
    if (b.tokens < 1) return { ok: false, remaining: 0, retryAfterSec: Math.ceil((1 - b.tokens) / ratePerMs / 1000) }
    b.tokens -= 1
    return { ok: true, remaining: Math.floor(b.tokens) }
  }

  /** Drops buckets idle for a full window (they'd be full anyway). At most once a second. */
  private sweep(t: number) {
    if (t - this.lastSweep < 1000 && this.buckets.size < this.maxBuckets) return
    this.lastSweep = t
    for (const [k, b] of this.buckets) {
      // LRU order: once one bucket is still in use, the newer ones are too.
      if (t - b.at >= b.windowMs) this.buckets.delete(k)
      else break
    }
  }
}

/**
 * Rate-limit key for a client address. IPv6 clients usually get a whole /64,
 * so one address per request would dodge any per-address limit: IPv6 is keyed
 * by its /64. IPv4-mapped IPv6 (::ffff:a.b.c.d) is keyed as the IPv4 address.
 */
export function rateKeyForIp(ip: string): string {
  const s = ip.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (mapped) return mapped[1]
  if (isIP(s) !== 6) return s
  return `${expandIpv6(s).slice(0, 4).join(':')}::/64`
}
