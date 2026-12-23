import { describe, it, expect } from 'vitest'
import { guardedPath, isUnlocked, lockSession, markUnlocked, routeRedirect, walletStage } from '../src/services/session'

describe('cold-start session lock', () => {
  it('starts locked and only opens on an explicit unlock', () => {
    expect(isUnlocked()).toBe(false)
    markUnlocked()
    expect(isUnlocked()).toBe(true)
    lockSession()
    expect(isUnlocked()).toBe(false)
  })
})

describe('which screens a link may open', () => {
  const SETUP = ['/onboarding', '/seed-phrase', '/seed-verify', '/setup-profile']
  const WALLET = ['/(tabs)', '/(tabs)/settings', '/send', '/swap', '/pay-qrph', '/tap', '/agent/abc', '/agent-fund/1', '/settings/export-keys', '/settings/security', '/link-device', '/some-new-screen']

  it('complete and locked: only the lock, never setup or a new password', () => {
    for (const p of [...SETUP, ...WALLET, '/create-password', '/import-wallet']) expect(routeRedirect(p, 'complete', false), p).toBe('/lock')
    expect(routeRedirect('/lock', 'complete', false)).toBeNull()
    expect(routeRedirect('/', 'complete', false)).toBeNull()
  })

  it('complete and unlocked: the wallet, but not first-time setup', () => {
    for (const p of [...WALLET, '/create-password', '/import-wallet']) expect(routeRedirect(p, 'complete', true), p).toBeNull()
    for (const p of SETUP) expect(routeRedirect(p, 'complete', true), p).toBe('/(tabs)')
  })

  it('no wallet: welcome, create and import only', () => {
    for (const p of ['/onboarding', '/seed-phrase', '/seed-verify', '/import-wallet']) expect(routeRedirect(p, 'none', false), p).toBeNull()
    for (const p of [...WALLET, '/setup-profile', '/create-password', '/lock']) expect(routeRedirect(p, 'none', false), p).toBe('/onboarding')
  })

  it('setup unfinished: it can be resumed, and nothing else opens', () => {
    for (const p of ['/setup-profile', '/create-password', '/lock']) expect(routeRedirect(p, 'unfinished', false), p).toBeNull()
    for (const p of [...WALLET, '/seed-phrase', '/seed-verify', '/import-wallet', '/onboarding']) expect(routeRedirect(p, 'unfinished', false), p).toBe('/lock')
  })

  it('a lookalike path is not an open one', () => {
    expect(routeRedirect('/lockpick', 'complete', false)).toBe('/lock')
    expect(routeRedirect('/onboarding-x', 'none', false)).toBe('/onboarding')
  })

  it('Home is not mistaken for the splash', () => {
    expect(guardedPath('/', ['(tabs)'])).toBe('/(tabs)')
    expect(guardedPath('/settings', ['(tabs)', 'settings'])).toBe('/(tabs)/settings')
    expect(guardedPath('/', [])).toBe('/')
    expect(guardedPath('/settings/security', ['settings', 'security'])).toBe('/settings/security')
  })

  it('stage: an unreadable password or lost app state locks, never opens setup', () => {
    expect(walletStage({ onboarded: false, password: false })).toBe('none')
    expect(walletStage({ onboarded: false, password: false, hasKeys: true })).toBe('none') // phrase saved, not confirmed yet
    expect(walletStage({ onboarded: true, password: false })).toBe('unfinished')
    expect(walletStage({ onboarded: true, password: true })).toBe('complete')
    expect(walletStage({ onboarded: true, password: null })).toBe('complete')
    expect(walletStage({ onboarded: false, password: true, hasKeys: true })).toBe('complete')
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
