import { afterEach, describe, expect, it, vi } from 'vitest'

// The real SDK: this check is about real XDR, not the global test mock.
vi.unmock('@stellar/stellar-sdk')
vi.hoisted(() => { process.env.EXPO_PUBLIC_RELAY_URL = 'https://relay.invalid' })
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { payQrPh, usdcRef, type QrPhQuote } from '@/services/qrphPay'
import { stellarService } from '@/services/stellar-service'

const me = Keypair.random()
const deposit = Keypair.random().publicKey()
const usdc = new Asset(usdcRef().code, usdcRef().issuer)
const xlm = Asset.native()
const other = new Asset('OTHER', Keypair.random().publicKey())
const soon = () => new Date(Date.now() + 10 * 60_000).toISOString()

const pay = (amount: string) => Operation.payment({ destination: deposit, asset: usdc, amount })
const path = (sendAsset: Asset, sendMax: string, destAmount: string, via: Asset[] = []) =>
  Operation.pathPaymentStrictReceive({ sendAsset, sendMax, destination: deposit, destAsset: usdc, destAmount, path: via })

function order(ops: ReturnType<typeof pay>[], sendMax?: string) {
  const b = new TransactionBuilder(new Account(me.publicKey(), '1'), { fee: '100', networkPassphrase: stellarService.passphrase })
  ops.forEach((op) => b.addOperation(op))
  return {
    orderId: 'o1', status: 1, statusLabel: '', depositAddress: deposit, memo: 'm', expiresAt: soon(),
    settlementAmount: '1', settlementCurrency: 'USDC', sendMax,
    encodedTransaction: b.addMemo(Memo.text('m')).setTimeout(300).build().toXDR(),
  }
}

/** Pays a 1 USDC quote with the given transaction; also returns what reached Stellar. */
async function run(ops: ReturnType<typeof pay>[], source: 'USDC' | 'XLM', o: { orderMax?: string; maxXlm?: string } = {}) {
  const submit = vi.spyOn(stellarService, 'submitSignedXdr').mockResolvedValue('f'.repeat(64))
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => order(ops, o.orderMax) }))
  const quote: QrPhQuote = { quoteId: 'q', fiatAmount: 58, fiatCurrency: 'PHP', settlementAmount: '1', settlementCurrency: 'USDC', exchangeRate: '58', expiresAt: soon() }
  const result = await payQrPh(me.secret(), quote, source, o.maxXlm).then(() => 'paid', (e: Error) => e.message)
  return { result, submitted: submit.mock.calls.length }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('a QR Ph order’s total stays within the confirmed amount', () => {
  const paid = { result: 'paid', submitted: 1 }
  const refused = { result: expect.stringMatching(/more than the quote/), submitted: 0 }

  it.each([
    ['one plain payment', [pay('1')], undefined],
    ['a payment in two parts', [pay('0.9'), pay('0.1')], undefined],
    ['USDC to USDC as a path payment', [path(usdc, '1', '1')], undefined],
    ['USDC to USDC with a 2% margin, where nothing is traded', [path(usdc, '1.02', '1')], '1.02'],
    ['the same with USDC listed in the path', [path(usdc, '1.02', '1', [usdc])], '1.02'],
    ['a route through another token at the exact amount', [path(usdc, '1', '1', [other])], '1'],
  ])('USDC: pays %s', async (_name, ops, orderMax) => {
    expect(await run(ops, 'USDC', { orderMax })).toEqual(paid)
  })

  it.each([
    ['one path payment up to the limit', [path(xlm, '10', '1')]],
    ['two that share the limit', [path(xlm, '9', '0.9'), path(xlm, '1', '0.1')]],
    ['a route through another token', [path(xlm, '10', '1', [other])]],
  ])('XLM: pays %s', async (_name, ops) => {
    expect(await run(ops, 'XLM', { orderMax: '10', maxXlm: '10' })).toEqual(paid)
  })

  it('USDC: compares a traded route with the confirmed amount', async () => {
    expect(await run([path(usdc, '2', '1', [other])], 'USDC')).toEqual(refused)
    expect(await run([path(usdc, '2', '1', [other])], 'USDC', { orderMax: '2' })).toEqual(refused)
    expect(await run([path(usdc, '1.0000001', '1', [other])], 'USDC', { orderMax: '2' })).toEqual(refused)
    expect(await run([pay('0.5'), path(usdc, '0.6', '0.5', [other])], 'USDC', { orderMax: '1' })).toEqual(refused)
  })

  it('XLM: compares the sum of all parts with the confirmed limit', async () => {
    const parts = [path(xlm, '10', '0.5'), path(xlm, '10', '0.5')]
    expect(await run(parts, 'XLM', { orderMax: '10', maxXlm: '10' })).toEqual(refused)
    expect(await run([path(xlm, '9', '0.9'), path(xlm, '1.0000001', '0.1')], 'XLM', { orderMax: '10', maxXlm: '10' })).toEqual(refused)
  })
})
