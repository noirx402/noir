import { describe, it, expect } from 'vitest'
import {
  detectTagModel,
  modelFromCapacity,
  parseGetVersion,
  tagProfile,
  TAG_PROFILES,
} from '@/lib/nfcHardware'

// GET_VERSION responses from the NXP datasheets (NTAG213/215/216, NT4H2421Gx).
const NTAG213 = [0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x0f, 0x03]
const NTAG215 = [0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x11, 0x03]
const NTAG216 = [0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x13, 0x03]
const NTAG424_DNA = [0x04, 0x04, 0x02, 0x30, 0x00, 0x11, 0x05]

describe('parseGetVersion', () => {
  it('identifies NTAG213, NTAG215 and NTAG216 by storage size', () => {
    expect(parseGetVersion(NTAG213)).toBe('NTAG213')
    expect(parseGetVersion(NTAG215)).toBe('NTAG215')
    expect(parseGetVersion(NTAG216)).toBe('NTAG216')
  })

  it('identifies NTAG424 DNA, with or without the 91 AF status word', () => {
    expect(parseGetVersion(NTAG424_DNA)).toBe('NTAG424_DNA')
    expect(parseGetVersion([...NTAG424_DNA, 0x91, 0xaf])).toBe('NTAG424_DNA')
  })

  it('does not confuse NTAG215 and NTAG424 DNA, which share storage byte 0x11', () => {
    expect(parseGetVersion(NTAG215)).not.toBe('NTAG424_DNA')
    expect(parseGetVersion(NTAG424_DNA)).not.toBe('NTAG215')
  })

  it('returns unknown for other vendors, product types and short or empty answers', () => {
    expect(parseGetVersion([0x00, 0x05, 0x04, 0x02, 0x01, 0x00, 0x0f, 0x03])).toBe('unknown')
    expect(parseGetVersion([0x00, 0x04, 0x03, 0x01, 0x01, 0x00, 0x0e, 0x03])).toBe('unknown') // MIFARE Ultralight EV1
    expect(parseGetVersion([0x00, 0x04, 0x04, 0x02, 0x01, 0x00, 0x15, 0x03])).toBe('unknown')
    expect(parseGetVersion([0x00, 0x04])).toBe('unknown')
    expect(parseGetVersion(null)).toBe('unknown')
    expect(parseGetVersion(undefined)).toBe('unknown')
  })
})

describe('modelFromCapacity', () => {
  it('maps Android NDEF sizes to NTAG21x models', () => {
    expect(modelFromCapacity(137)).toBe('NTAG213')
    expect(modelFromCapacity(492)).toBe('NTAG215')
    expect(modelFromCapacity(504)).toBe('NTAG215')
    expect(modelFromCapacity(868)).toBe('NTAG216')
  })

  it('returns unknown for missing or unrecognised sizes', () => {
    expect(modelFromCapacity(0)).toBe('unknown')
    expect(modelFromCapacity(null)).toBe('unknown')
    expect(modelFromCapacity(46)).toBe('unknown') // MIFARE Ultralight
    expect(modelFromCapacity(716)).toBe('unknown')
  })
})

describe('detectTagModel', () => {
  it('prefers GET_VERSION over the capacity guess', () => {
    expect(detectTagModel({ version: NTAG216, maxSize: 137 })).toEqual({ model: 'NTAG216', source: 'version' })
  })

  it('falls back to capacity when GET_VERSION fails', () => {
    expect(detectTagModel({ version: null, maxSize: 137 })).toEqual({ model: 'NTAG213', source: 'capacity' })
  })

  it('reports unknown when neither signal is usable (e.g. iOS with no version answer)', () => {
    expect(detectTagModel({ version: null })).toEqual({ model: 'unknown', source: 'none' })
  })
})

describe('tag profiles', () => {
  it('marks NTAG213 as supported and the other tags as planned for later Sprint 2 weeks', () => {
    expect(tagProfile('NTAG213').status).toBe('supported')
    expect(tagProfile('NTAG215').status).toBe('planned')
    expect(tagProfile('NTAG216').status).toBe('planned')
    expect(tagProfile('NTAG424_DNA').status).toBe('planned')
    expect(tagProfile('unknown').status).toBe('unsupported')
  })

  it('only NTAG424 DNA has authenticated taps', () => {
    const authenticated = Object.values(TAG_PROFILES).filter((p) => p.authenticatedTaps).map((p) => p.model)
    expect(authenticated).toEqual(['NTAG424_DNA'])
  })
})
