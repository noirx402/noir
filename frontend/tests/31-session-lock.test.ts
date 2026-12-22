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
