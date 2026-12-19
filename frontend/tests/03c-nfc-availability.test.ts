import { describe, it, expect } from 'vitest'
import { classifyNfcUnavailable, nfcUnavailableCopy, NO_CARD_DETECTED } from '@/lib/nfcAvailability'

const iphone = { os: 'ios', isPad: false }
const ipad = { os: 'ios', isPad: true }
const android = { os: 'android', isPad: false }

describe('classifyNfcUnavailable', () => {
  it('is null when NFC can be used', () => {
    expect(classifyNfcUnavailable(iphone, { hasNativeModule: true, readingAvailable: true })).toBeNull()
    expect(classifyNfcUnavailable(android, { hasNativeModule: true, readingAvailable: true })).toBeNull()
  })

  // The iPhone 15 report: a sideloaded unsigned IPA has no NFC entitlement, so
  // Core NFC says readingAvailable = false on a phone that does have NFC.
  it('blames the build, not the hardware, on an iPhone', () => {
    expect(classifyNfcUnavailable(iphone, { hasNativeModule: true, readingAvailable: false })).toBe('not-entitled')
  })

  it('reports no reader on Android phones and iPads without NFC', () => {
    expect(classifyNfcUnavailable(android, { hasNativeModule: true, readingAvailable: false })).toBe('no-hardware')
    expect(classifyNfcUnavailable(ipad, { hasNativeModule: true, readingAvailable: false })).toBe('no-hardware')
  })

  it('reports a missing native module first (Expo Go, web)', () => {
    expect(classifyNfcUnavailable(iphone, { hasNativeModule: false, readingAvailable: false })).toBe('no-native-module')
  })
})

describe('nfcUnavailableCopy', () => {
  it('never tells an iPhone user their phone has no NFC reader', () => {
    const copy = nfcUnavailableCopy('not-entitled')
    for (const text of [copy.title, copy.message, copy.short, copy.status]) {
      expect(text.toLowerCase()).not.toContain('no nfc reader')
    }
    expect(copy.message).toContain('TestFlight')
    expect(copy.short).toContain('TestFlight')
  })

  it('keeps the no-reader wording for phones that really have none', () => {
    expect(nfcUnavailableCopy('no-hardware').message).toContain('no NFC reader')
  })

  it('differs from the plain "no card detected" message', () => {
    for (const r of ['not-entitled', 'no-native-module', 'no-hardware'] as const) {
      expect(nfcUnavailableCopy(r).short).not.toBe(NO_CARD_DETECTED)
    }
  })
})
