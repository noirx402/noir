import { describe, it, expect } from 'vitest'
import { isOpenRoute, isUnlocked, lockSession, markUnlocked } from '../src/services/session'

describe('cold-start session lock', () => {
  it('starts locked and only opens on an explicit unlock', () => {
    expect(isUnlocked()).toBe(false)
    markUnlocked()
    expect(isUnlocked()).toBe(true)
    lockSession()
    expect(isUnlocked()).toBe(false)
  })

  it('lets setup and the lock screen through, and nothing that can sign', () => {
    for (const p of ['/', '/lock', '/onboarding', '/create-password', '/setup-profile', '/import-wallet', '/seed-phrase', '/seed-verify']) {
      expect(isOpenRoute(p)).toBe(true)
    }
    for (const p of ['/send', '/swap', '/pay-qrph', '/tap', '/agent/abc', '/agent-fund', '/settings/export-keys', '/(tabs)', '/link-device']) {
      expect(isOpenRoute(p)).toBe(false)
    }
  })
})

describe('a link opened while locked', () => {
  it('is returned once, only after unlocking, and only for reviewable screens', async () => {
    const s = await import('@/services/session')
    s.lockSession()
    s.rememberRoute('/export-keys', {})
    s.rememberRoute('/send', { to: 'GABC', amount: undefined })
    expect(s.takeRememberedRoute()).toBeNull()
    s.markUnlocked()
    expect(s.takeRememberedRoute()).toEqual({ pathname: '/send', params: { to: 'GABC' } })
    expect(s.takeRememberedRoute()).toBeNull()
    s.rememberRoute('/settings/export-keys', {})
    expect(s.takeRememberedRoute()).toBeNull()
    s.lockSession()
  })
})
