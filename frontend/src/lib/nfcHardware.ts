/**
 * NFC hardware layer — tag-type detection shared by Android and iOS.
 *
 * Noir identifies a tag by its UID (see services/nfc.ts and lib/cardTap.ts).
 * This module answers a second question: *which chip* is it? That decides
 * what a tag can safely be used for — a static-UID NTAG21x is an identifier
 * only, while an NTAG424 DNA can prove each tap with a SUN message (Sprint 2,
 * Week 3).
 *
 * Detection, strongest signal first:
 *   1. GET_VERSION (NXP command 0x60). Exact chip model, same bytes on both
 *      platforms: NfcA transceive on Android, MIFARE command on iOS.
 *   2. NDEF capacity (Android only reports it). A fallback for when the
 *      version command is refused; it cannot tell NTAG424 DNA apart.
 *
 * Everything here is pure so it can be unit-tested without a phone.
 */

export type TagModel = 'NTAG213' | 'NTAG215' | 'NTAG216' | 'NTAG424_DNA' | 'unknown'

/** Where the model came from: the chip itself, a capacity guess, or nothing. */
export type DetectionSource = 'version' | 'capacity' | 'none'

/**
 * `supported`: validated in this sprint. `planned`: detected, but its
 * end-to-end validation is scheduled for a later week of Sprint 2.
 */
export type SupportStatus = 'supported' | 'planned' | 'unsupported'

export interface TagProfile {
  model: TagModel
  label: string
  /** User memory in bytes (NDEF area). Noir does not store data on the tag. */
  userMemoryBytes: number
  /** True when every tap carries a fresh, verifiable value (SUN/SDM). */
  authenticatedTaps: boolean
  status: SupportStatus
}

export const TAG_PROFILES: Record<TagModel, TagProfile> = {
  NTAG213: { model: 'NTAG213', label: 'NTAG213', userMemoryBytes: 144, authenticatedTaps: false, status: 'supported' },
  NTAG215: { model: 'NTAG215', label: 'NTAG215', userMemoryBytes: 504, authenticatedTaps: false, status: 'supported' },
  NTAG216: { model: 'NTAG216', label: 'NTAG216', userMemoryBytes: 888, authenticatedTaps: false, status: 'supported' },
  NTAG424_DNA: {
    model: 'NTAG424_DNA',
    label: 'NTAG424 DNA',
    userMemoryBytes: 416,
    authenticatedTaps: true,
    status: 'planned',
  },
  unknown: { model: 'unknown', label: 'Unknown tag', userMemoryBytes: 0, authenticatedTaps: false, status: 'unsupported' },
}

/** NXP GET_VERSION command, sent over NfcA (Android) or as a MIFARE command (iOS). */
export const GET_VERSION_COMMAND = [0x60]

const NXP_VENDOR_ID = 0x04
const NTAG_PRODUCT_TYPE = 0x04
const PROTOCOL_TYPE2 = 0x03 // NFC Forum Type 2 (NTAG21x)
const PROTOCOL_ISO14443_4 = 0x05 // ISO-DEP (NTAG424 DNA)

/** NTAG21x storage-size byte → model (NXP NTAG213/215/216 datasheet, table "GET_VERSION response"). */
const NTAG21X_STORAGE: Record<number, TagModel> = {
  0x0f: 'NTAG213',
  0x11: 'NTAG215',
  0x13: 'NTAG216',
}

/**
 * Parse a GET_VERSION response into a chip model.
 *
 * NTAG21x answers 8 bytes: 00 04 04 02 01 00 <storage> 03.
 * NTAG424 DNA answers (ISO-DEP, first frame) 04 04 02 30 00 11 05, sometimes
 * followed by the status word 91 AF. Anything else is `unknown`.
 */
export function parseGetVersion(response: readonly number[] | null | undefined): TagModel {
  if (!response || response.length < 7) return 'unknown'
  // The NTAG21x response starts with a fixed 0x00 header byte; the 424 DNA one doesn't.
  const v = response[0] === 0x00 && response.length >= 8 ? response.slice(1) : response
  const [vendor, productType, , major, , storage, protocol] = v
  if (vendor !== NXP_VENDOR_ID || productType !== NTAG_PRODUCT_TYPE) return 'unknown'
  if (protocol === PROTOCOL_TYPE2) return NTAG21X_STORAGE[storage] ?? 'unknown'
  if (protocol === PROTOCOL_ISO14443_4 && major === 0x30) return 'NTAG424_DNA'
  return 'unknown'
}

/**
 * Guess an NTAG21x model from Android's `Ndef.getMaxSize()`. The NDEF area is
 * a little smaller than the user memory (TLV overhead), and phones round it
 * differently, so each model gets a range.
 */
export function modelFromCapacity(maxSize: number | null | undefined): TagModel {
  if (!maxSize || maxSize <= 0) return 'unknown'
  if (maxSize >= 130 && maxSize <= 144) return 'NTAG213'
  if (maxSize >= 480 && maxSize <= 504) return 'NTAG215'
  if (maxSize >= 860 && maxSize <= 888) return 'NTAG216'
  return 'unknown'
}

export interface DetectionInput {
  /** GET_VERSION response, or null when the command failed or wasn't sent. */
  version?: readonly number[] | null
  /** NDEF max size from the native tag object (Android). */
  maxSize?: number | null
}

export interface DetectionResult {
  model: TagModel
  source: DetectionSource
}

export function detectTagModel({ version, maxSize }: DetectionInput): DetectionResult {
  const fromVersion = parseGetVersion(version)
  if (fromVersion !== 'unknown') return { model: fromVersion, source: 'version' }
  const fromCapacity = modelFromCapacity(maxSize)
  if (fromCapacity !== 'unknown') return { model: fromCapacity, source: 'capacity' }
  return { model: 'unknown', source: 'none' }
}

export function tagProfile(model: TagModel): TagProfile {
  return TAG_PROFILES[model] ?? TAG_PROFILES.unknown
}

/**
 * One line for the card screens: the chip and what a tap proves. Static-UID
 * tags (NTAG21x) only identify the card; an NTAG424 DNA proves each tap.
 */
export function tagSummary(model: TagModel | undefined): string {
  if (!model) return 'Not recorded'
  const p = tagProfile(model)
  if (p.model === 'unknown') return 'NFC tag (model not detected)'
  return p.authenticatedTaps ? `${p.label} · signed taps` : `${p.label} · ID only`
}

/** device_registry `TagProfile.model` numbers (Sprint 2 contract). */
const REGISTRY_MODEL: Record<TagModel, number> = { unknown: 0, NTAG213: 1, NTAG215: 2, NTAG216: 3, NTAG424_DNA: 4 }

/**
 * The profile device_registry records for a tag. `sun` (every tap proven by
 * an NTAG 424 DNA SUN message) only applies to an NTAG 424 DNA.
 */
export function registryProfile(model: TagModel | undefined, sun = false): { model: number; sun: boolean } {
  const m = model ?? 'unknown'
  if (sun && m !== 'NTAG424_DNA') throw new Error('Only an NTAG 424 DNA can prove its taps.')
  return { model: REGISTRY_MODEL[m], sun }
}
