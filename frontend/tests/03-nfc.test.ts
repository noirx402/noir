import { describe, it, expect, vi, beforeEach } from 'vitest'

describe('NFC Service', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('returns available=false when no native module', async () => {
    const { nfcService } = await import('@/services/nfc')
    expect(nfcService.available).toBe(false)
  })

  it('isSupported returns false without hardware', async () => {
    const { nfcService } = await import('@/services/nfc')
    const supported = await nfcService.isSupported()
    expect(supported).toBe(false)
  })

  it('readTag returns null without hardware', async () => {
    const { nfcService } = await import('@/services/nfc')
    const tag = await nfcService.readTag()
    expect(tag).toBeNull()
  })

  it('writeTag returns false without hardware', async () => {
    const { nfcService } = await import('@/services/nfc')
    const written = await nfcService.writeTag({ walletAddress: 'GABC', deviceLabel: 'Test', activationUrl: 'noirwallet://' })
    expect(written).toBe(false)
  })

  it('initialize returns false without hardware', async () => {
    const { nfcService } = await import('@/services/nfc')
    const result = await nfcService.initialize()
    expect(result).toBe(false)
  })

  it('cleanup does not throw without hardware', async () => {
    const { nfcService } = await import('@/services/nfc')
    expect(() => nfcService.cleanup()).not.toThrow()
  })

  it('readTag respects timeout parameter', async () => {
    const { nfcService } = await import('@/services/nfc')
    const tag = await nfcService.readTag(1000)
    expect(tag).toBeNull()
  })
})

describe('requestWithTimeout', () => {
  // iOS Simulator / iPads: CoreNFC can't start a session and the native
  // requestTechnology callback never fires. The wait must still end.
  it('rejects when the native request never settles', async () => {
    const { requestWithTimeout } = await import('@/services/nfc')
    const never = new Promise(() => {})
    await expect(requestWithTimeout(never, 50)).rejects.toThrow('NFC request timed out')
  })

  it('resolves with the native result when a tag arrives in time', async () => {
    const { requestWithTimeout } = await import('@/services/nfc')
    await expect(requestWithTimeout(Promise.resolve('Ndef'), 1000)).resolves.toBe('Ndef')
  })
})

describe('useNfc Hook (logic only)', () => {
  it('exports a function', async () => {
    const { useNfc } = await import('@/hooks/useNfc')
    expect(typeof useNfc).toBe('function')
  })
})

describe('nfcService.noCardMessage', () => {
  it('explains the real cause instead of "no card detected" when NFC is unusable', async () => {
    const { nfcService } = await import('@/services/nfc')
    // No native module in the test runner.
    expect(await nfcService.unavailableReason()).toBe('no-native-module')
    expect(await nfcService.noCardMessage()).toBe('This version of the app was built without NFC support.')
  })
})
