import { describe, it, expect, vi } from 'vitest'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import {
  createPaymentRequest, signPaymentRequest, paymentRequestBytes, type SignedPaymentRequest, type NoirAgentPolicy,
} from '@noirx402/agent-sdk'

vi.mock('@/services/secureStorage', () => ({
  secureGetItem: vi.fn(() => Promise.resolve(null)),
  secureSetItem: vi.fn(() => Promise.resolve()),
  secureDeleteItem: vi.fn(() => Promise.resolve()),
}))

import { cardPins, openPin, pinProblem, pinRefusalText, sealPin, PIN_TRIES, type PinStore } from '@/lib/cardPin'
import { handleOwnerRequest, type OwnerCard, type OwnerDeps } from '@/services/paymentRelay'

const NET = Networks.TESTNET
const HASH = 'ab'.repeat(32)
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const merchant = Keypair.random()
const agent = Keypair.random()
const card: OwnerCard = { deviceHash: HASH, label: 'Daily Carry', agentIndex: 2, agentPublicKey: agent.publicKey(), agentSecret: agent.secret() }
const policy: NoirAgentPolicy = { agent: agent.publicKey(), asset: XLM, maxAmount: 500_000_000n, expiresAt: null, periodSecs: 86_400, periodCap: 1_000_000_000n }

const request = (xlm: number, payee = merchant): SignedPaymentRequest =>
  signPaymentRequest(createPaymentRequest({
    network: NET, deviceHash: HASH, merchant: payee.publicKey(), asset: XLM, amount: BigInt(xlm * 1e7), label: 'Kape',
  }), payee.secret())

const memoryStore = (): PinStore & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, get: async (h) => data.get(h) ?? null, set: async (h, v) => { data.set(h, v) }, remove: async (h) => { data.delete(h) } }
}

describe('card PIN: sealing on the tapped phone', () => {
  it('only the card’s agent key opens it, and only for the request it was made for', () => {
    const s = request(3)
    const bytes = paymentRequestBytes(s.request)
    const sealed = sealPin('4821', agent.publicKey(), bytes)
    expect(openPin(sealed, agent.secret(), bytes)).toBe('4821')
    // Another card's key can't read it.
    expect(openPin(sealed, Keypair.random().secret(), bytes)).toBeNull()
    // Moved onto another request (another payee, amount or nonce): refused.
    expect(openPin(sealed, agent.secret(), paymentRequestBytes(request(3).request))).toBeNull()
    expect(openPin(sealed, agent.secret(), paymentRequestBytes({ ...s.request, amount: '990000000' }))).toBeNull()
    // Changed on the way: refused.
    const flipped = { ...sealed, ct: (sealed.ct[0] === '0' ? '1' : '0') + sealed.ct.slice(1) }
    expect(openPin(flipped, agent.secret(), bytes)).toBeNull()
    expect(openPin({ v: 1 }, agent.secret(), bytes)).toBeNull()
  })

  it('doesn’t show how long the PIN is, and uses a fresh key each time', () => {
    const bytes = paymentRequestBytes(request(1).request)
    const four = sealPin('1234', agent.publicKey(), bytes)
    const six = sealPin('123456', agent.publicKey(), bytes)
    expect(four.ct.length).toBe(six.ct.length)
    expect(sealPin('1234', agent.publicKey(), bytes).epk).not.toBe(four.epk)
    expect(openPin(six, agent.secret(), bytes)).toBe('123456')
  })

  it('accepts 4 to 6 digits only', () => {
    expect(pinProblem('1234')).toBeNull()
    expect(pinProblem('123456')).toBeNull()
    expect(pinProblem('123')).not.toBeNull()
    expect(pinProblem('1234567')).not.toBeNull()
    expect(pinProblem('12a4')).not.toBeNull()
    expect(() => sealPin('12', agent.publicKey(), new Uint8Array())).toThrow()
  })
})

describe('card PIN: the record on the owner’s phone', () => {
  it('keeps only a salted hash, and locks after too many wrong PINs in a row', async () => {
    const store = memoryStore()
    const pins = cardPins(store)
    expect(await pins.check(HASH, '1111')).toEqual({ ok: false, reason: 'no_pin' })
    await pins.set(HASH, '2580')
    expect(store.data.get(HASH)).not.toContain('2580')
    expect(await pins.check(HASH, '2580')).toEqual({ ok: true })

    expect(await pins.check(HASH, '0000')).toEqual({ ok: false, reason: 'wrong', triesLeft: 2, nowLocked: false })
    // A right PIN clears the count.
    expect(await pins.check(HASH, '2580')).toEqual({ ok: true })
    for (let i = 1; i < PIN_TRIES; i++) await pins.check(HASH, '0000')
    expect(await pins.check(HASH, '0000')).toEqual({ ok: false, reason: 'wrong', triesLeft: 0, nowLocked: true })
    // Locked: even the right PIN is refused until a new one is set.
    expect(await pins.check(HASH, '2580')).toEqual({ ok: false, reason: 'locked' })
    expect(await pins.status(HASH)).toEqual({ set: true, locked: true, triesLeft: 0 })
    await pins.set(HASH, '369258')
    expect(await pins.status(HASH)).toEqual({ set: true, locked: false, triesLeft: PIN_TRIES })
    expect(await pins.check(HASH, '369258')).toEqual({ ok: true })
  }, 30_000)

  it('counts guesses that arrive together one by one', async () => {
    const pins = cardPins(memoryStore())
    await pins.set(HASH, '2580')
    const results = await Promise.all(['1', '2', '3', '4'].map((d) => pins.check(HASH, d.repeat(4))))
    expect(results.map((r) => (r.ok ? 'ok' : r.reason))).toEqual(['wrong', 'wrong', 'wrong', 'locked'])
  }, 30_000)

  it('tells the payer what went wrong', () => {
    expect(pinRefusalText({ ok: false, reason: 'wrong', triesLeft: 1, nowLocked: false })).toBe('Wrong PIN. 1 try left.')
    expect(pinRefusalText({ ok: false, reason: 'wrong', triesLeft: 0, nowLocked: true })).toMatch(/now locked/)
    expect(pinRefusalText({ ok: false, reason: 'locked' })).toMatch(/locked/)
  })
})

describe('card PIN: the owner’s phone answers a relayed tap', () => {
  async function setup(pin: string | null, over: Partial<OwnerDeps> = {}) {
    const pins = cardPins(memoryStore())
    if (pin) await pins.set(HASH, pin)
    const seen = new Set<string>()
    const reports: unknown[] = []
    const paid: { merchant: string; amount: bigint }[] = []
    const confirm = vi.fn(async () => true)
    const onPinLocked = vi.fn()
    const d: OwnerDeps = {
      networkPassphrase: NET,
      getPolicy: async () => policy,
      getDailyRemaining: async () => 1_000_000_000n,
      getEscrow: async () => 2_000_000_000n,
      getAutoApprove: async () => 50_000_000n,
      getSun: async () => null,
      setSun: async () => {},
      seen: async (n) => seen.has(n),
      markSeen: async (n) => { seen.add(n) },
      pay: async (_c, m, a) => { paid.push({ merchant: m, amount: a }); return 'f'.repeat(64) },
      confirm,
      report: async (_id, _c, r) => { reports.push(r) },
      pins,
      onPinLocked,
      ...over,
    }
    return { d, pins, seen, reports, paid, confirm, onPinLocked }
  }
  const withPin = (s: SignedPaymentRequest, pin: string) => sealPin(pin, agent.publicKey(), paymentRequestBytes(s.request))

  it('the right PIN pays at once, with no prompt, even to a new payee above auto-approve', async () => {
    const { d, paid, reports, confirm } = await setup('2580')
    const s = request(40)
    expect(await handleOwnerRequest('id', s, card, d, withPin(s, '2580'))).toEqual({ outcome: 'paid', txHash: 'f'.repeat(64) })
    expect(confirm).not.toHaveBeenCalled()
    expect(paid).toEqual([{ merchant: merchant.publicKey(), amount: 400_000_000n }])
    expect(reports).toEqual([{ status: 'paid', txHash: 'f'.repeat(64) }])
  }, 30_000)

  it('a wrong PIN pays nothing, says how many tries are left, and is answered once', async () => {
    const { d, paid, seen, reports } = await setup('2580')
    const s = request(3)
    expect(await handleOwnerRequest('id', s, card, d, withPin(s, '1111'))).toEqual({ outcome: 'declined', reason: 'Wrong PIN. 2 tries left.' })
    expect(paid).toHaveLength(0)
    expect(seen.has(s.request.nonce)).toBe(true)
    expect(reports).toEqual([{ status: 'declined', reason: 'Wrong PIN. 2 tries left.' }])
    // Polled again: no second try is spent.
    expect(await handleOwnerRequest('id', s, card, d, withPin(s, '1111'))).toEqual({ outcome: 'declined', reason: 'Already handled' })
    expect(await d.pins!.status(HASH)).toMatchObject({ triesLeft: 2 })
  }, 30_000)

  it('locks the card on the last wrong PIN and tells the owner', async () => {
    const { d, paid, onPinLocked } = await setup('2580')
    for (let i = 0; i < PIN_TRIES; i++) {
      const s = request(3)
      await handleOwnerRequest(`id${i}`, s, card, d, withPin(s, '9999'))
    }
    expect(onPinLocked).toHaveBeenCalledOnce()
    const s = request(3)
    expect((await handleOwnerRequest('next', s, card, d, withPin(s, '2580'))).outcome).toBe('declined')
    expect(paid).toHaveLength(0)
  }, 30_000)

  it('refuses a tap with no PIN, or a PIN taken from another request, without spending a try', async () => {
    const { d, paid } = await setup('2580')
    const s = request(3)
    expect(await handleOwnerRequest('a', s, card, d)).toEqual({ outcome: 'declined', reason: 'This card needs its PIN. Tap it again and enter the PIN.' })
    // The relay moves a right PIN onto its own request, paying someone else.
    const honest = request(3)
    const theirs = request(3, Keypair.random())
    expect((await handleOwnerRequest('b', theirs, card, d, withPin(honest, '2580'))).outcome).toBe('declined')
    expect(paid).toHaveLength(0)
    expect(await d.pins!.status(HASH)).toMatchObject({ triesLeft: PIN_TRIES })
  }, 30_000)

  it('policy refusals come before the PIN, so an over-limit tap costs no try', async () => {
    const { d } = await setup('2580')
    const s = request(60) // over the 50 XLM per-payment limit
    expect((await handleOwnerRequest('id', s, card, d, withPin(s, '0000'))).outcome).toBe('declined')
    expect(await d.pins!.status(HASH)).toMatchObject({ triesLeft: PIN_TRIES })
  }, 30_000)

  it('a card with no PIN yet still asks its owner, as before', async () => {
    const { d, confirm, paid } = await setup(null)
    const s = request(3)
    expect((await handleOwnerRequest('id', s, card, d, withPin(s, '1234'))).outcome).toBe('paid')
    expect(confirm).toHaveBeenCalledOnce()
    expect(paid).toHaveLength(1)
  })
})
