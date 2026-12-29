import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk'

/** Tag models device_registry records (`TagProfile.model`). */
export const TAG_MODELS = ['unknown', 'NTAG213', 'NTAG215', 'NTAG216', 'NTAG424_DNA'] as const
export type NoirTagModel = typeof TAG_MODELS[number]

/**
 * A tag's hardware profile in device_registry (Sprint 2). `sun` is true when
 * the tag proves every tap with an NTAG 424 DNA SUN message; only an
 * NTAG424_DNA may set it.
 */
export interface NoirTagProfile {
  model: NoirTagModel
  sun: boolean
}

/** ScVal for a `TagProfile` struct (fields sorted by name, as Soroban expects). */
export function tagProfileScVal(p: NoirTagProfile): xdr.ScVal {
  const model = TAG_MODELS.indexOf(p.model)
  if (model < 0) throw new Error(`Unknown tag model: ${p.model}`)
  if (p.sun && p.model !== 'NTAG424_DNA') throw new Error('Only an NTAG 424 DNA can prove taps with SUN.')
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('model'), val: nativeToScVal(model, { type: 'u32' }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('sun'), val: xdr.ScVal.scvBool(p.sun) }),
  ])
}

/** Decodes a device_registry `TagProfile` ScVal. */
export function parseTagProfile(val: xdr.ScVal): NoirTagProfile {
  const raw = scValToNative(val) as { model: number; sun: boolean }
  return { model: TAG_MODELS[Number(raw.model)] ?? 'unknown', sun: raw.sun === true }
}
