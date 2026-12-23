import { describe, it, expect, vi } from 'vitest'

// The real SDK: this check is about real XDR, not the global test mock.
vi.unmock('@stellar/stellar-sdk')
import { Keypair, Account, TransactionBuilder, Operation, Asset, Memo, Networks } from '@stellar/stellar-sdk'
import { checkGaianTransaction, MAX_GAIAN_FEE_STROOPS, type ExpectedGaianPayment } from '@/domain/gaianTx'

const wallet = Keypair.random().publicKey()
const deposit = Keypair.random().publicKey()
const attacker = Keypair.random().publicKey()
const USDC = { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }
const usdc = new Asset(USDC.code, USDC.issuer)

function build(ops: any[], o: { source?: string; fee?: string; memo?: string; network?: string } = {}) {
  const b = new TransactionBuilder(new Account(o.source ?? wallet, '1'), { fee: o.fee ?? '100', networkPassphrase: o.network ?? Networks.TESTNET })
  ops.forEach((op) => b.addOperation(op))
  if (o.memo) b.addMemo(Memo.text(o.memo))
  return b.setTimeout(300).build().toXDR()
}
const pay = (amount = '2.7031250', dest = deposit, asset = usdc) => Operation.payment({ destination: dest, asset, amount })
const expected = (x: Partial<ExpectedGaianPayment> = {}): ExpectedGaianPayment => ({
  wallet, networkPassphrase: Networks.TESTNET, depositAddress: deposit, settlement: USDC, settlementAmount: '2.703125', source: USDC, memo: 'ord-1', ...x,
})

describe('checkGaianTransaction', () => {
  it('accepts exactly the order: USDC to the deposit address, right amount and memo', () => {
    const r = checkGaianTransaction(build([pay()], { memo: 'ord-1' }), expected())
    expect(r).toEqual({ spend: '2.703125', spendAsset: 'USDC', feeXlm: '0.00001', ops: 1 })
  })
  it('accepts an XLM order paid through a path payment within sendMax', () => {
    const op = Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '30', destination: deposit, destAsset: usdc, destAmount: '2.703125', path: [] })
    const r = checkGaianTransaction(build([op], { memo: 'ord-1' }), expected({ source: 'XLM', sendMax: '30' }))
    expect(r.spendAsset).toBe('XLM')
    expect(r.spend).toBe('30')
  })

  const refusals: [string, () => string, Partial<ExpectedGaianPayment>?, RegExp?][] = [
    ['pays someone else', () => build([pay(undefined, attacker)], { memo: 'ord-1' }), {}, /someone other/],
    ['pays more than the order', () => build([pay('27.03125')], { memo: 'ord-1' }), {}, /not 2\.703125/],
    ['pays less than the order', () => build([pay('1')], { memo: 'ord-1' }), {}, /not 2\.703125/],
    ['splits into two payments that add up to more', () => build([pay(), pay('1')], { memo: 'ord-1' }), {}, /not 2\.703125/],
    ['pays in another token', () => build([pay('2.703125', deposit, Asset.native())], { memo: 'ord-1' }), {}, /pays in XLM/],
    ['adds a trustline', () => build([pay(), Operation.changeTrust({ asset: new Asset('SCAM', attacker) })], { memo: 'ord-1' }), {}, /changeTrust/],
    ['adds a signer', () => build([pay(), Operation.setOptions({ signer: { ed25519PublicKey: attacker, weight: 1 } })], { memo: 'ord-1' }), {}, /setOptions/],
    ['merges the account away', () => build([pay(), Operation.accountMerge({ destination: attacker })], { memo: 'ord-1' }), {}, /accountMerge/],
    ['spends from another account', () => build([Operation.payment({ destination: deposit, asset: usdc, amount: '2.703125', source: attacker })], { memo: 'ord-1' }), {}, /another account/],
    ['is from another wallet', () => build([pay()], { memo: 'ord-1', source: attacker }), {}, /not from your wallet/],
    // No 'another network' case: the passphrase isn't in the XDR, only in what is
    // signed. The phone signs with its own network's passphrase, so the signature
    // is useless on any other network.
    ['charges a huge fee', () => build([pay()], { memo: 'ord-1', fee: String(MAX_GAIAN_FEE_STROOPS + 1) }), {}, /network fee/],
    ['carries another memo', () => build([pay()], { memo: 'ord-2' }), {}, /memo/],
    ['may spend more XLM than quoted', () => build([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '300', destination: deposit, destAsset: usdc, destAmount: '2.703125', path: [] })], { memo: 'ord-1' }), { source: 'XLM', sendMax: '30' }, /more than the quote/],
    ['is not a transaction', () => 'AAAA', {}, /not a valid/],
    ['pays plain USDC when XLM was chosen', () => build([pay()], { memo: 'ord-1' }), { source: 'XLM', sendMax: '30' }, /chose XLM/],
    ['has no XLM limit for an XLM order', () => build([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '30', destination: deposit, destAsset: usdc, destAmount: '2.703125', path: [] })], { memo: 'ord-1' }), { source: 'XLM' }, /no XLM limit/],
    ['outlives the order', () => build([pay()], { memo: 'ord-1' }), { latestExpiry: Math.floor(Date.now() / 1000) + 10 }, /long after the order/],
  ]
  for (const [name, tx, x, msg] of refusals) {
    it(`refuses a transaction that ${name}`, () => {
      expect(() => checkGaianTransaction(tx(), expected(x))).toThrow(msg ?? /refused/)
    })
  }
})

describe('checkGaianTransaction expiry', () => {
  it('refuses a transaction that never expires', () => {
    const b = new TransactionBuilder(new Account(wallet, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(pay()).addMemo(Memo.text('ord-1')).setTimeout(0).build().toXDR()
    expect(() => checkGaianTransaction(b, expected({ latestExpiry: Math.floor(Date.now() / 1000) + 600 }))).toThrow(/never expires/)
  })
  it('accepts one that ends before the order does', () => {
    expect(() => checkGaianTransaction(build([pay()], { memo: 'ord-1' }), expected({ latestExpiry: Math.floor(Date.now() / 1000) + 600 }))).not.toThrow()
  })
})
