import { describe, expect, it } from 'vitest'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import { createPaymentRequest, decidePaymentRequest } from '../src/index.js'

const agent = Keypair.random().publicKey()
const asset = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
type Input = Parameters<typeof decidePaymentRequest>[0]
const decide = (over: Partial<Input> = {}) => decidePaymentRequest({
  request: createPaymentRequest({ network: Networks.TESTNET, deviceHash: 'ab'.repeat(32), merchant: Keypair.random().publicKey(), asset, amount: 30_000_000n }),
  agent,
  policy: { agent, maxAmount: 0n, asset, expiresAt: null, periodSecs: 0, periodCap: 0n },
  periodRemaining: null, escrowBalance: 100_000_000n, autoApproveCap: 50_000_000n, freshTap: true,
  ...over,
})

describe('decidePaymentRequest knownPayee', () => {
  it('asks the owner when the payee is not known', () => {
    expect(decide({ knownPayee: false })).toEqual({ action: 'confirm' })
    expect(decide({ knownPayee: null as unknown as boolean })).toEqual({ action: 'confirm' })
  })

  it('changes nothing when left out or true', () => {
    for (const known of [{}, { knownPayee: undefined }, { knownPayee: true }]) {
      expect(decide(known)).toEqual({ action: 'auto' })
      expect(decide({ ...known, freshTap: false })).toEqual({ action: 'confirm' })
      expect(decide({ ...known, autoApproveCap: 0n })).toEqual({ action: 'confirm' })
    }
  })

  it('still refuses what the policy refuses', () => {
    expect(decide({ knownPayee: false, escrowBalance: 1n })).toEqual({ action: 'refuse', reason: 'insufficient_escrow' })
    expect(decide({ knownPayee: true, policy: null })).toEqual({ action: 'refuse', reason: 'no_agent' })
  })
})
