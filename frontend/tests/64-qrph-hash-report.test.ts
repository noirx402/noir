// After a QR Ph payment is on Stellar, Noir keeps telling the gateway its hash for a while, without making anyone wait.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('@stellar/stellar-sdk')
vi.hoisted(() => { process.env.EXPO_PUBLIC_RELAY_URL = 'https://relay.invalid' })
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { payQrPh, usdcRef, type QrPhQuote } from '@/services/qrphPay'
import { stellarService } from '@/services/stellar-service'

const me = Keypair.random()
const deposit = Keypair.random().publicKey()
const HASH = 'f'.repeat(64)
const soon = () => new Date(Date.now() + 10 * 60_000).toISOString()

function order() {
  const tx = new TransactionBuilder(new Account(me.publicKey(), '1'), { fee: '100', networkPassphrase: stellarService.passphrase })
    .addOperation(Operation.payment({ destination: deposit, asset: new Asset(usdcRef().code, usdcRef().issuer), amount: '1' }))
    .addMemo(Memo.text('m')).setTimeout(300).build()
  return { orderId: 'o1', status: 1, statusLabel: '', depositAddress: deposit, memo: 'm', expiresAt: soon(), settlementAmount: '1', settlementCurrency: 'USDC', encodedTransaction: tx.toXDR() }
}

let reports: { body: string; signature: string }[]
let submit: any
/** The gateway hears the hash only from this attempt on. */
let hearsFrom: number

beforeEach(() => {
  vi.useFakeTimers()
  reports = []; hearsFrom = 1
  submit = vi.spyOn(stellarService, 'submitSignedXdr').mockResolvedValue(HASH)
  vi.stubGlobal('fetch', async (url: string, init: any) => {
    if (!url.endsWith('/verify')) return { ok: true, json: async () => order() }
    reports.push({ body: init.body, signature: init.headers['X-Noir-Signature'] })
    if (reports.length >= hearsFrom) return { ok: true, json: async () => ({}) }
    if (reports.length % 2) throw new Error('Network request failed')
    return { ok: false, status: 502, json: async () => ({}) }
  })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const pay = () => {
  const quote: QrPhQuote = { quoteId: 'q', fiatAmount: 58, fiatCurrency: 'PHP', settlementAmount: '1', settlementCurrency: 'USDC', exchangeRate: '58', expiresAt: soon() }
  return payQrPh(me.secret(), quote, 'USDC')
}

describe('telling the gateway which transaction paid a QR Ph order', () => {
  it('asks once when it is heard', async () => {
    await pay()
    await vi.runAllTimersAsync()
    expect(reports).toHaveLength(1)
  })

  it('goes on in the background until it is heard, signing each request anew', async () => {
    hearsFrom = 3
    expect((await pay()).hash).toBe(HASH)
    expect(reports).toHaveLength(1)
    await vi.runAllTimersAsync()
    expect(reports).toHaveLength(3)
    expect(new Set(reports.map((r) => r.body))).toEqual(new Set([JSON.stringify({ transactionHash: HASH })]))
    expect(new Set(reports.map((r) => r.signature)).size).toBe(3)
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('stops after a few tries, quietly', async () => {
    hearsFrom = Infinity
    await expect(pay()).resolves.toMatchObject({ orderId: 'o1', hash: HASH })
    await vi.runAllTimersAsync()
    expect(reports).toHaveLength(6)
    expect(vi.getTimerCount()).toBe(0)
    expect(submit).toHaveBeenCalledTimes(1)
  })
})
