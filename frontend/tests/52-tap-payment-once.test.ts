import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real SDK: these checks are about real XDR, not the global test mock.
vi.unmock('@stellar/stellar-sdk')
const disk = vi.hoisted(() => ({ data: new Map<string, string>(), readFails: false, writeFails: false }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => { if (disk.readFails) throw new Error('disk'); return disk.data.get(k) ?? null },
    setItem: async (k: string, v: string) => { if (disk.writeFails) throw new Error('disk'); disk.data.set(k, v) },
    removeItem: async (k: string) => { disk.data.delete(k) },
  },
}))
import { Account, Address, Keypair, Operation, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { Config } from '@/constants/config'
import type { ExpectedTapPayment } from '@/services/tapPaymentCheck'

const contract = () => StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const [ESCROW, USDC] = [contract(), contract()]
const shop = Keypair.random().publicKey()
const CARD = 'ab'.repeat(32)
const NOW = 1_800_000_000
const HASH = 'a'.repeat(64)

const payment = () => {
  const kp = Keypair.random()
  const tx = new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: '100', networkPassphrase: Config.networkPassphrase })
    .addOperation(Operation.invokeContractFunction({
      contract: ESCROW,
      function: 'pay',
      args: [
        new Address(kp.publicKey()).toScVal(), xdr.ScVal.scvBytes(Buffer.from(CARD, 'hex')), new Address(shop).toScVal(),
        new Address(USDC).toScVal(), nativeToScVal(25_000_000n, { type: 'i128' }), nativeToScVal(7n, { type: 'u64' }),
      ],
    })).setTimeout(300).build()
  tx.sign(kp)
  return tx
}
const sale = (nonce: string, requestedAt = NOW): ExpectedTapPayment =>
  ({ escrowContract: ESCROW, recipient: shop, asset: USDC, amount: 25_000_000n, deviceHash: CARD, requestedAt, nonce })

/** Checks `hash` for a sale as a freshly started app: only what is on disk carries over. */
async function verify(hash: string, s: ExpectedTapPayment, envelope: xdr.TransactionEnvelope | string, time: { createdAt?: unknown } = { createdAt: String(NOW + 5) }) {
  vi.resetModules()
  const { verifyTapPayment } = await import('@/services/tapPaymentCheck')
  return verifyTapPayment(hash, s, {
    getTransaction: async () => ({ status: 'SUCCESS', envelopeXdr: envelope, ...(time as { createdAt?: string }) }), sleep: async () => {}, attempts: 2,
  })
}
const accepted = { ok: true, fn: 'pay' }
const refused = { ok: false, reason: 'too_old' }

beforeEach(() => { disk.data.clear(); disk.readFails = false; disk.writeFails = false })

describe('the time a payment landed', () => {
  const env = payment().toEnvelope().toXDR('base64')
  it.each([['text', String], ['a number', Number]])('is read when it arrives as %s', async (_name, as) => {
    expect(await verify(HASH, sale('n1'), env, { createdAt: as(NOW + 5) })).toEqual(accepted)
    expect(await verify(HASH, sale('n1'), env, { createdAt: as(NOW - 60) })).toEqual(accepted)
    expect(await verify(HASH, sale('n1'), env, { createdAt: as(NOW - 61) })).toEqual(refused)
  })
  it.each([[undefined], [null], [''], ['0'], ['soon'], [NaN]])('counts as not found yet when it is %s', async (createdAt) => {
    expect(await verify(HASH, sale('n1'), env, { createdAt })).toEqual({ ok: false, reason: 'not_found' })
    expect(disk.data.size).toBe(0)
  })
})

describe('with the SDK’s bytes as plain Uint8Arrays, as on a phone', () => {
  const own = Object.getOwnPropertyDescriptor(Buffer.prototype, 'subarray')!
  const slice = Uint8Array.prototype.subarray
  beforeEach(() => {
    delete (Buffer.prototype as any).subarray
    Uint8Array.prototype.subarray = function (this: Uint8Array, a?: number, b?: number) {
      const s = slice.call(this, a, b)
      return new Uint8Array(s.buffer, s.byteOffset, s.byteLength)
    } as any
  })
  afterEach(() => {
    delete (Uint8Array.prototype as any).subarray
    Object.defineProperty(Buffer.prototype, 'subarray', own)
  })

  const tx = payment()
  it.each([['decoded', tx.toEnvelope()], ['base64', tx.toEnvelope().toXDR('base64')]])('a payment settles its own sale only (%s)', async (_name, env) => {
    expect(tx.toEnvelope().toXDR().constructor).toBe(Uint8Array)
    expect(await verify(HASH, sale('n1'), env)).toEqual(accepted)
    expect(await verify(HASH, sale('n1'), env)).toEqual(accepted)
    expect(await verify(HASH, sale('n2', NOW + 30), env)).toEqual(refused)
  })
})

describe('the list of accepted payments', () => {
  const tx = payment()
  const env = tx.toEnvelope().toXDR('base64')

  it('a payment is listed with the sale it was accepted for, and the list is still there after a restart', async () => {
    expect(await verify(HASH, sale('n1'), env)).toEqual(accepted)
    expect(await verify(HASH, sale('n1'), env)).toEqual(accepted)
    expect(await verify(HASH, sale('n2', NOW + 30), env)).toEqual(refused)
    expect(await verify(HASH.toUpperCase(), sale('n2', NOW + 30), env)).toEqual(refused)
  })
  it('has one entry for a payment that a fee bump carries', async () => {
    const bump = TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), '200', tx, Config.networkPassphrase).toEnvelope().toXDR('base64')
    expect(await verify(HASH, sale('n1'), bump)).toEqual(accepted)
    expect(await verify('b'.repeat(64), sale('n2', NOW + 30), bump)).toEqual(refused)
  })
  it('accepts two payments of the same amount', async () => {
    expect(await verify(HASH, sale('n1'), env)).toEqual(accepted)
    expect(await verify('b'.repeat(64), sale('n2', NOW + 30), payment().toEnvelope().toXDR('base64'))).toEqual(accepted)
  })
  it('remembers only accepted payments', async () => {
    expect(await verify(HASH, { ...sale('n1'), amount: 1n }, env)).toEqual({ ok: false, reason: 'wrong_amount' })
    expect(await verify(HASH, sale('n2'), env)).toEqual(accepted)
  })
  it('never refuses a payment over a storage problem', async () => {
    disk.writeFails = true
    expect(await verify(HASH, sale('n1'), env)).toEqual(accepted)
    disk.readFails = true
    expect(await verify(HASH, sale('n2'), env)).toEqual(accepted)
    disk.readFails = disk.writeFails = false
    // After a failed read the list is as it was.
    expect(await verify(HASH, sale('n1'), env)).toEqual(accepted)
    disk.readFails = true
    await verify('b'.repeat(64), sale('n2'), payment().toEnvelope().toXDR('base64'))
    disk.readFails = false
    expect(await verify(HASH, sale('n3'), env)).toEqual(refused)
    for (const damaged of ['{', '{}', 'null', '[null]']) {
      disk.data.set('noir.tap.accepted', damaged)
      expect(await verify(HASH, sale('n3'), env)).toEqual(accepted)
    }
  })
  it('keeps a bounded list, newest last', async () => {
    disk.data.set('noir.tap.accepted', JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ hash: `h${i}`, nonce: `x${i}` }))))
    expect(await verify(HASH, sale('n1'), env)).toEqual(accepted)
    const list = JSON.parse(disk.data.get('noir.tap.accepted')!)
    expect([list.length, list[0].hash, list.at(-1).nonce]).toEqual([500, 'h1', 'n1'])
  })
})
