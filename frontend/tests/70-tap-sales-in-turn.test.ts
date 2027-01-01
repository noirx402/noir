// Two sales checked at the same moment are handled one after the other.
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The real SDK: these checks are about real XDR, not the global test mock.
vi.unmock('@stellar/stellar-sdk')
const disk = vi.hoisted(() => ({ data: new Map<string, string>(), fails: false }))
vi.mock('@react-native-async-storage/async-storage', () => {
  // Storage takes a moment, as on a phone.
  const slow = async <T,>(work: () => T) => {
    await new Promise((r) => setTimeout(r, 5))
    if (disk.fails) throw new Error('disk')
    return work()
  }
  return {
    default: {
      getItem: (k: string) => slow(() => disk.data.get(k) ?? null),
      setItem: (k: string, v: string) => slow(() => { disk.data.set(k, v) }),
    },
  }
})
import { Account, Address, Keypair, Operation, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { Config } from '@/constants/config'
import { verifyTapPayment } from '@/services/tapPaymentCheck'

const contract = () => StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const [ESCROW, USDC] = [contract(), contract()]
const shop = Keypair.random().publicKey()
const CARD = 'ab'.repeat(32)
const NOW = 1_800_000_000

function payment() {
  const payer = Keypair.random().publicKey()
  const tx = new TransactionBuilder(new Account(payer, '1'), { fee: '100', networkPassphrase: Config.networkPassphrase })
    .addOperation(Operation.invokeContractFunction({
      contract: ESCROW,
      function: 'pay',
      args: [
        new Address(payer).toScVal(), xdr.ScVal.scvBytes(Buffer.from(CARD, 'hex')), new Address(shop).toScVal(),
        new Address(USDC).toScVal(), nativeToScVal(10_000_000n, { type: 'i128' }), nativeToScVal(1n, { type: 'u64' }),
      ],
    })).setTimeout(300).build()
  return { hash: Buffer.from(tx.hash()).toString('hex'), envelopeXdr: tx.toEnvelope().toXDR('base64') }
}
const verify = (p: ReturnType<typeof payment>, nonce: string) => verifyTapPayment(p.hash, {
  escrowContract: ESCROW, recipient: shop, asset: USDC, amount: 10_000_000n, deviceHash: CARD, requestedAt: NOW, nonce,
}, { getTransaction: async () => ({ status: 'SUCCESS', envelopeXdr: p.envelopeXdr, createdAt: String(NOW + 5) }), sleep: async () => {}, attempts: 1 })
const saved = () => JSON.parse(disk.data.get('noir.tap.accepted') ?? '[]')

beforeEach(() => { disk.data.clear(); disk.fails = false })

describe('two checks at the same moment', () => {
  it('keep one payment with one sale', async () => {
    const p = payment()
    const results = await Promise.all([verify(p, 'n1'), verify(p, 'n2')])
    expect(results.map((r) => r.ok)).toEqual([true, false])
    expect(saved()).toEqual([{ hash: p.hash, nonce: 'n1' }])
  })
  it('keep both of two different payments', async () => {
    const [a, b] = [payment(), payment()]
    const results = await Promise.all([verify(a, 'n1'), verify(b, 'n2')])
    expect(results.map((r) => r.ok)).toEqual([true, true])
    expect(saved()).toEqual([{ hash: a.hash, nonce: 'n1' }, { hash: b.hash, nonce: 'n2' }])
  })
  it('go on after a storage problem', async () => {
    disk.fails = true
    expect((await Promise.all([verify(payment(), 'n1'), verify(payment(), 'n2')])).map((r) => r.ok)).toEqual([true, true])
    disk.fails = false
    const p = payment()
    expect((await verify(p, 'n3')).ok).toBe(true)
    expect(saved()).toEqual([{ hash: p.hash, nonce: 'n3' }])
  })
})
