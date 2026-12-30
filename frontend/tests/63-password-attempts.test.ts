// Password attempts are checked one at a time: each is saved, then checked.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const secure = vi.hoisted(() => new Map<string, string>())
const h = vi.hoisted(() => ({
  /** Runs while a hash is being computed. */
  during: async () => {},
  running: 0, most: 0, hashes: 0, failWrites: false,
}))
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: async (k: string) => secure.get(k) ?? null,
  secureSetItem: async (k: string, v: string) => { if (h.failWrites) throw new Error('storage'); secure.set(k, v) },
  secureDeleteItem: async (k: string) => { secure.delete(k) },
  isSecretKey: () => false,
}))
vi.mock('@noble/hashes/argon2.js', () => ({
  argon2idAsync: async (pw: string) => {
    h.hashes++
    h.most = Math.max(h.most, ++h.running)
    try { await h.during() } finally { h.running-- }
    return new TextEncoder().encode(pw.padEnd(32, '.').slice(0, 32))
  },
}))

import { FREE_ATTEMPTS, getLockout, lockoutDurationMs, setPassword, verifyPassword } from '@/services/appPassword'

const RIGHT = 'correct-horse1'
const WRONG = 'wrong-horse1'
const T0 = 1_800_000_000_000
const saved = () => JSON.parse(secure.get('app_password_attempts') ?? 'null')
const miss = async (times: number) => { for (let i = 0; i < times; i++) await verifyPassword(WRONG, T0) }

beforeEach(async () => {
  secure.clear()
  Object.assign(h, { during: async () => {}, failWrites: false })
  await setPassword(RIGHT)
  Object.assign(h, { running: 0, most: 0, hashes: 0 })
})

describe('counting password attempts', () => {
  it('saves each attempt first', async () => {
    await miss(FREE_ATTEMPTS)
    let seen: any
    h.during = async () => { seen = saved() }
    await verifyPassword(WRONG, T0)
    expect(seen).toEqual({ failures: FREE_ATTEMPTS + 1, lockedUntil: T0 + lockoutDurationMs(FREE_ATTEMPTS + 1) })
  })

  it('gives the same answers and waits as before', async () => {
    for (let i = 1; i <= FREE_ATTEMPTS + 1; i++) {
      expect(await verifyPassword(WRONG, T0)).toEqual({ ok: false, reason: 'wrong', failures: i, retryAfterMs: lockoutDurationMs(i) })
      expect(saved()).toEqual({ failures: i, lockedUntil: lockoutDurationMs(i) ? T0 + lockoutDurationMs(i) : 0 })
    }
    expect(await verifyPassword(RIGHT, T0 + 1)).toMatchObject({ reason: 'locked', retryAfterMs: lockoutDurationMs(FREE_ATTEMPTS + 1) - 1 })
  })

  it('never locks out the right password on the attempt that would start a wait', async () => {
    await miss(FREE_ATTEMPTS)
    expect(await verifyPassword(RIGHT, T0)).toEqual({ ok: true })
    expect(saved()).toBeNull()
  })

  it('does not show a running attempt as a wait', async () => {
    await miss(FREE_ATTEMPTS)
    let shown: Promise<{ lockedUntil: number }> | undefined
    h.during = async () => { shown = getLockout() }
    await verifyPassword(RIGHT)
    expect((await shown)!.lockedUntil).toBe(0)
  })

  it('checks one attempt at a time, each against the count before it', async () => {
    await miss(FREE_ATTEMPTS)
    h.hashes = 0
    h.during = () => new Promise((r) => setTimeout(r, 5))
    const [a, b] = await Promise.all([verifyPassword(WRONG, T0), verifyPassword(WRONG, T0)])
    expect(a).toMatchObject({ reason: 'wrong', failures: FREE_ATTEMPTS + 1 })
    expect(b).toMatchObject({ reason: 'locked', failures: FREE_ATTEMPTS + 1 })
    expect([h.hashes, h.most]).toEqual([1, 1])
  })

  it.each([0, 2])('takes the count back when the check itself breaks after %s misses', async (misses) => {
    await miss(misses)
    const before = saved()
    h.during = async () => { throw new Error('out of memory') }
    await expect(verifyPassword(RIGHT, T0)).rejects.toThrow('out of memory')
    expect(saved()).toEqual(before)
    h.during = async () => {}
    expect(await verifyPassword(RIGHT, T0)).toEqual({ ok: true })
  })

  it('still opens with the right password when the count can’t be saved, and still reports it for a wrong one', async () => {
    h.failWrites = true
    expect(await verifyPassword(RIGHT, T0)).toEqual({ ok: true })
    await expect(verifyPassword(WRONG, T0)).rejects.toThrow('storage')
  })

  it('is not affected by a clock that went back', async () => {
    await miss(2)
    expect(await verifyPassword(RIGHT, T0 - 3_600_000)).toEqual({ ok: true })
  })
})
