import { describe, it, expect, vi } from 'vitest'

// The real SDK: these checks are about real XDR, not the global test mock.
vi.unmock('@stellar/stellar-sdk')
import {
  Keypair, Account, TransactionBuilder, Operation, Networks, Address, StrKey, nativeToScVal, xdr, Asset,
} from '@stellar/stellar-sdk'
import {
  checkTapTransaction, checkTapInvocation, contractInvocations, verifyTapPayment, tapRefusalMessage,
  type ExpectedTapPayment,
} from '@/services/tapPaymentCheck'

const contract = () => StrKey.encodeContract(Keypair.random().rawPublicKey())
const ESCROW = contract()
const USDC = contract()
const XLM = contract()
const merchant = Keypair.random().publicKey()
const attacker = Keypair.random().publicKey()
const agent = Keypair.random().publicKey()
const HASH = 'ab'.repeat(32)
const NOW = 1_800_000_000

const exp = (x: Partial<ExpectedTapPayment> = {}): ExpectedTapPayment => ({
  escrowContract: ESCROW, recipient: merchant, asset: USDC, amount: 25_000_000n, deviceHash: HASH, requestedAt: NOW, ...x,
})

function call(o: { contract?: string; fn?: string; device?: string; to?: string; asset?: string; amount?: bigint; ops?: number; feeBump?: boolean } = {}) {
  const op = Operation.invokeContractFunction({
    contract: o.contract ?? ESCROW,
    function: o.fn ?? 'pay',
    args: [
      new Address(agent).toScVal(),
      xdr.ScVal.scvBytes(Buffer.from(o.device ?? HASH, 'hex')),
      new Address(o.to ?? merchant).toScVal(),
      new Address(o.asset ?? USDC).toScVal(),
      nativeToScVal(o.amount ?? 25_000_000n, { type: 'i128' }),
      nativeToScVal(7n, { type: 'u64' }),
    ],
  })
  const kp = Keypair.random()
  const b = new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  for (let i = 0; i < (o.ops ?? 1); i++) b.addOperation(op)
  const tx = b.setTimeout(300).build()
  if (!o.feeBump) return tx.toEnvelope()
  tx.sign(kp)
  return TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), '200', tx, Networks.TESTNET).toEnvelope()
}
const ok = (env: xdr.TransactionEnvelope, createdAt = NOW + 5) => ({ status: 'SUCCESS', envelopeXdr: env, createdAt })

describe('checkTapTransaction (merchant-side check of a relayed payment)', () => {
  it('accepts payment_escrow.pay for this card, merchant, token and amount', () => {
    expect(checkTapTransaction(ok(call()), exp())).toEqual({ ok: true, fn: 'pay' })
  })
  it('accepts authorize (escrowed for this merchant) too, and base64 or fee-bumped envelopes', () => {
    expect(checkTapTransaction(ok(call({ fn: 'authorize' })), exp())).toEqual({ ok: true, fn: 'authorize' })
    expect(checkTapTransaction({ status: 'SUCCESS', envelopeXdr: call().toXDR('base64'), createdAt: NOW }, exp()).ok).toBe(true)
    expect(checkTapTransaction(ok(call({ feeBump: true })), exp()).ok).toBe(true)
  })

  const refusals: [string, Parameters<typeof call>[0], string][] = [
    ['pays someone else', { to: attacker }, 'wrong_recipient'],
    ['pays a different amount', { amount: 1n }, 'wrong_amount'],
    ['pays in another token', { asset: XLM }, 'wrong_asset'],
    ['is another card', { device: 'cd'.repeat(32) }, 'wrong_device'],
    ['calls another contract', { contract: contract() }, 'wrong_contract'],
    ['calls another function', { fn: 'fund_escrow' }, 'wrong_function'],
    ['bundles more than one call', { ops: 2 }, 'not_one_call'],
  ]
  for (const [what, o, reason] of refusals) {
    it(`refuses a transaction that ${what}`, () => {
      expect(checkTapTransaction(ok(call(o)), exp())).toEqual({ ok: false, reason })
    })
  }

  it('refuses a failed, missing or older-than-the-request transaction', () => {
    expect(checkTapTransaction({ status: 'FAILED', envelopeXdr: call() }, exp())).toEqual({ ok: false, reason: 'failed' })
    expect(checkTapTransaction({ status: 'NOT_FOUND' }, exp())).toEqual({ ok: false, reason: 'not_found' })
    // An old successful payment of the same sale, re-reported for a new one.
    expect(checkTapTransaction(ok(call(), NOW - 3600), exp())).toEqual({ ok: false, reason: 'too_old' })
  })

  it('refuses a classic payment dressed up as one', () => {
    const b = new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    b.addOperation(Operation.payment({ destination: merchant, asset: Asset.native(), amount: '2.5' }))
    const env = b.setTimeout(300).build().toEnvelope()
    expect(contractInvocations(env)[0].fn).toBe('<payment>')
    expect(checkTapTransaction(ok(env), exp()).ok).toBe(false)
  })

  it('checks a call with the wrong number of arguments as malformed', () => {
    expect(checkTapInvocation({ contractId: ESCROW, fn: 'pay', args: [] }, exp())).toEqual({ ok: false, reason: 'malformed' })
  })
})

describe('verifyTapPayment', () => {
  it('waits for the transaction to land, then checks it', async () => {
    const answers = [{ status: 'NOT_FOUND' }, ok(call())]
    const r = await verifyTapPayment('a'.repeat(64), exp(), { getTransaction: async () => answers.shift()!, sleep: async () => {} })
    expect(r).toEqual({ ok: true, fn: 'pay' })
  })
  it('gives up as not paid when it never shows up, and never retries a mismatch', async () => {
    let calls = 0
    const never = await verifyTapPayment('a'.repeat(64), exp(), { getTransaction: async () => { calls++; return { status: 'NOT_FOUND' } }, sleep: async () => {}, attempts: 3 })
    expect([never, calls]).toEqual([{ ok: false, reason: 'not_found' }, 3])
    calls = 0
    const wrong = await verifyTapPayment('a'.repeat(64), exp(), { getTransaction: async () => { calls++; return ok(call({ to: attacker })) }, sleep: async () => {} })
    expect([wrong, calls]).toEqual([{ ok: false, reason: 'wrong_recipient' }, 1])
    expect(tapRefusalMessage('wrong_recipient')).toMatch(/Nothing was received/)
  })
  it('refuses a malformed hash without a lookup', async () => {
    const r = await verifyTapPayment('nope', exp(), { getTransaction: async () => { throw new Error('should not call') } })
    expect(r).toEqual({ ok: false, reason: 'malformed' })
  })
})
