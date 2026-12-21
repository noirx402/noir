/**
 * Sprint 2, Week 2: NTAG213, NTAG215 and NTAG216 read the same way on iOS
 * (Core NFC, MIFARE command) and Android (NfcA). The same tag must give the
 * same UID, and so the same registry hash, on both platforms, or a card linked
 * on one phone would not pay on the other.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

const GET_VERSION: Record<string, number[]> = {
  NTAG213: [0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x0f, 0x03],
  NTAG215: [0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x11, 0x03],
  NTAG216: [0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x13, 0x03],
}
const UID_BYTES = [0x04, 0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0x80]
const UID_HEX = '04A1B2C3D4E580'

type OS = 'ios' | 'android'

/**
 * A fake react-native-nfc-manager. Each platform reports the tag ID in its own
 * shape: iOS as lowercase hex (as Core NFC exposes it), Android as a byte array.
 */
function fakeNfc(os: OS, model: keyof typeof GET_VERSION, maxSize: number) {
  const calls = { requested: [] as string[][], mifare: 0, nfcA: 0 }
  const mod = {
    NfcTech: { NfcA: 'NfcA', Ndef: 'Ndef', IsoDep: 'IsoDep' },
    Ndef: {},
    default: {
      start: vi.fn(async () => {}),
      isSupported: vi.fn(async () => true),
      requestTechnology: vi.fn(async (techs: string[]) => { calls.requested.push(techs) }),
      getTag: vi.fn(async () => ({
        id: os === 'ios' ? UID_HEX.toLowerCase() : UID_BYTES,
        type: 'NFC-A',
        maxSize: os === 'android' ? maxSize : undefined,
      })),
      sendMifareCommandIOS: vi.fn(async () => { calls.mifare++; return GET_VERSION[model] }),
      nfcAHandler: { transceive: vi.fn(async () => { calls.nfcA++; return GET_VERSION[model] }) },
      setAlertMessageIOS: vi.fn(async () => {}),
      cancelTechnologyRequest: vi.fn(async () => {}),
    },
  }
  return { mod, calls }
}

async function readOn(os: OS, model: keyof typeof GET_VERSION, maxSize = 0) {
  vi.resetModules()
  vi.doMock('react-native', () => ({ Platform: { OS: os, select: (o: any) => o[os] ?? o.default } }))
  const nfc = await import('@/services/nfc')
  const fake = fakeNfc(os, model, maxSize)
  nfc.setNfcModuleForTests(fake.mod)
  const tag = await nfc.nfcService.readTag(1000)
  nfc.setNfcModuleForTests(null)
  return { tag, calls: fake.calls }
}

const registryHash = (uid: string) => bytesToHex(sha256(new TextEncoder().encode(uid)))

afterEach(() => {
  vi.doUnmock('react-native')
  vi.resetModules()
})

describe('NFC hardware layer on iOS and Android', () => {
  for (const model of ['NTAG213', 'NTAG215', 'NTAG216'] as const) {
    it(`detects ${model} on both platforms`, async () => {
      const ios = await readOn('ios', model)
      const android = await readOn('android', model)
      expect(ios.tag?.model).toBe(model)
      expect(android.tag?.model).toBe(model)
    })
  }

  it('reads the same UID, and so the same registry hash, on iOS and Android', async () => {
    const ios = await readOn('ios', 'NTAG215')
    const android = await readOn('android', 'NTAG215')
    expect(ios.tag?.uid).toBe(UID_HEX)
    expect(android.tag?.uid).toBe(UID_HEX)
    expect(registryHash(ios.tag!.uid)).toBe(registryHash(android.tag!.uid))
  })

  it('asks the chip over Core NFC on iOS and over NfcA on Android', async () => {
    const ios = await readOn('ios', 'NTAG216')
    expect(ios.calls.mifare).toBe(1)
    expect(ios.calls.nfcA).toBe(0)
    const android = await readOn('android', 'NTAG216')
    expect(android.calls.nfcA).toBe(1)
    expect(android.calls.mifare).toBe(0)
  })

  it('never opens an ISO-DEP session on iOS (it would need app-specific AIDs)', async () => {
    const ios = await readOn('ios', 'NTAG213')
    expect(ios.calls.requested[0]).not.toContain('IsoDep')
  })

  it('falls back to the NDEF capacity on Android when GET_VERSION is refused', async () => {
    vi.resetModules()
    vi.doMock('react-native', () => ({ Platform: { OS: 'android', select: (o: any) => o.android ?? o.default } }))
    const nfc = await import('@/services/nfc')
    const fake = fakeNfc('android', 'NTAG215', 496)
    fake.mod.default.nfcAHandler.transceive = vi.fn(async () => { throw new Error('tag lost') })
    nfc.setNfcModuleForTests(fake.mod)
    const tag = await nfc.nfcService.readTag(1000)
    nfc.setNfcModuleForTests(null)
    expect(tag?.model).toBe('NTAG215')
    expect(tag?.uid).toBe(UID_HEX)
  })
})
