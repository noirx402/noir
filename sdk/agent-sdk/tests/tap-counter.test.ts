import { describe, expect, it } from 'vitest'
import { deriveCardKeys, makeSunMessage, verifySun } from '../src/index.js'

const uid = '04de5f1eacc040'
const keys = deriveCardKeys('00112233445566778899aabbccddeeff', uid)
const tap = makeSunMessage(keys, uid, 5)
const verify = (lastCounter: unknown) => verifySun(tap, keys, { expectedUid: uid, lastCounter: lastCounter as number })
const accepted = { ok: true, uid, counter: 5 }
const refused = { ok: false, reason: 'replayed' }

describe('verifySun lastCounter', () => {
  it.each([['NaN', NaN], ['text that is not a number', 'abc'], ['an object', {}]])('needs a number to compare with: %s', (_n, last) => {
    expect(verify(last)).toEqual(refused)
  })

  it('accepts a tap when no counter is given', () => {
    expect(verifySun(tap, keys)).toEqual(accepted)
    expect(verify(undefined)).toEqual(accepted)
    expect(verify(null)).toEqual(accepted)
  })

  it.each([['number', 4, 5], ['numeric text', '4', '5'], ['bigint', 4n, 5n]])('compares with a stored %s', (_n, lower, same) => {
    expect(verify(lower)).toEqual(accepted)
    expect(verify(same)).toEqual(refused)
  })
})
