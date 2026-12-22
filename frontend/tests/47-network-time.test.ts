import { afterEach, describe, expect, it, vi } from 'vitest'
import { Account, Keypair } from '@stellar/stellar-sdk/axios'
import { StellarService } from '@/services/stellar-service'
import { GIVE_UP_AFTER_MS } from '@/services/txMonitor'
import { humanizeStellarError } from '@/lib/stellarErrors'

afterEach(() => { vi.useRealTimers() })

/** A send with Horizon stubbed out; returns the transaction that was submitted. */
async function submitted(fetchTimebounds: () => Promise<unknown>) {
  const kp = Keypair.random()
  const svc = new StellarService({ network: 'testnet' })
  let tx: any
  ;(svc as any).horizon = {
    loadAccount: async () => new Account(kp.publicKey(), '1'),
    fetchTimebounds,
    submitTransaction: async (t: any) => { tx = t; return { hash: 'h' } },
  }
  await svc.submitPayment({ sourceSecret: kp.secret(), destination: kp.publicKey(), amount: '1' })
  return tx
}

describe('transaction time limit', () => {
  it('follows Stellar\'s clock, not a phone clock that is behind', async () => {
    const network = 1_800_000_000
    vi.useFakeTimers({ now: (network - 600) * 1000, toFake: ['Date'] })
    const tx = await submitted(async () => ({ minTime: 0, maxTime: network + 30 }))
    expect(Number(tx.timeBounds.maxTime)).toBe(network + 30)
  })

  it('falls back to the phone\'s clock, and always expires long before txMonitor gives up', async () => {
    const now = 1_800_000_000
    vi.useFakeTimers({ now: now * 1000, toFake: ['Date'] })
    const tx = await submitted(async () => { throw new Error('offline') })
    expect(Number(tx.timeBounds.maxTime)).toBe(now + 30)
    expect(30_000 * 4).toBeLessThan(GIVE_UP_AFTER_MS)
  })

  it('a missed limit points at the phone\'s date and time', () => {
    for (const raw of ['Transaction Failed (tx_too_late)', 'tx_too_early', 'Transaction error: txTooLate']) {
      expect(humanizeStellarError(raw)).toMatch(/date and time/)
    }
  })
})
