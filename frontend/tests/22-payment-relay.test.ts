import { describe, it, expect, vi } from 'vitest'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import {
  createPaymentRequest, signPaymentRequest, type SignedPaymentRequest, type NoirAgentPolicy, type NoirEvent,
} from '@noirx402/agent-sdk'

vi.mock('@/services/secureStorage', () => ({
  secureGetItem: vi.fn(() => Promise.resolve(null)),
  secureSetItem: vi.fn(() => Promise.resolve()),
  secureDeleteItem: vi.fn(() => Promise.resolve()),
}))

import { handleOwnerRequest, sunConfigFromTap, type OwnerCard, type OwnerDeps, type CardSunConfig } from '@/services/paymentRelay'
import { cardPaymentNotices } from '@/lib/cardPayments'
import { buildAgentPolicy } from '@/domain/x402'
import { firstNdefUrl } from '@/services/nfc'

const NET = Networks.TESTNET
const HASH = 'ab'.repeat(32)
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const merchant = Keypair.random()
const agent = Keypair.random()
const card: OwnerCard = { deviceHash: HASH, label: 'Daily Carry', agentIndex: 2, agentPublicKey: agent.publicKey(), agentSecret: agent.secret() }
const policy: NoirAgentPolicy = { agent: agent.publicKey(), asset: XLM, maxAmount: 500_000_000n, expiresAt: null, periodSecs: 86_400, periodCap: 1_000_000_000n }

const request = (xlm: number, over: Partial<Parameters<typeof createPaymentRequest>[0]> = {}): SignedPaymentRequest =>
  signPaymentRequest(createPaymentRequest({
    network: NET, deviceHash: HASH, merchant: merchant.publicKey(), asset: XLM, amount: BigInt(xlm * 1e7), label: 'Kape', ...over,
  }), merchant.secret())

function deps(over: Partial<OwnerDeps> = {}) {
  const seen = new Set<string>()
  const reports: unknown[] = []
  const paid: { merchant: string; amount: bigint }[] = []
  const d: OwnerDeps = {
    networkPassphrase: NET,
    getPolicy: async () => policy,
    getDailyRemaining: async () => 1_000_000_000n,
    getEscrow: async () => 2_000_000_000n,
    getAutoApprove: async () => 50_000_000n, // 5 XLM
    getSun: async () => null,
    setSun: async () => {},
    seen: async (n) => seen.has(n),
    markSeen: async (n) => { seen.add(n) },
    pay: async (_c, m, a) => { paid.push({ merchant: m, amount: a }); return 'f'.repeat(64) },
    confirm: async () => true,
    report: async (_id, _c, r) => { reports.push(r) },
    ...over,
  }
  return { d, reports, paid, seen }
}

describe('owner phone: handling a relayed tap', () => {
  it('never auto-pays on a card ID alone: a card without tap proofs asks the owner every time', async () => {
    const confirm = vi.fn(async () => true)
    const { d, paid, reports } = deps({ confirm })
    const r = await handleOwnerRequest('id1', request(3), card, d)
    expect(confirm).toHaveBeenCalledOnce()
    expect(r).toEqual({ outcome: 'paid', txHash: 'f'.repeat(64) })
    expect(paid).toEqual([{ merchant: merchant.publicKey(), amount: 30_000_000n }])
    expect(reports).toEqual([{ status: 'paid', txHash: 'f'.repeat(64) }])
    // No answer within the expiry means no payment.
    const silent = deps({ confirm: async () => null })
    expect(await handleOwnerRequest('id2', request(3), card, silent.d)).toEqual({ outcome: 'waiting' })
    expect(silent.paid).toHaveLength(0)
  })

  it('asks above the auto-approve amount and respects the answer', async () => {
    const yes = deps({ confirm: async () => true })
    expect((await handleOwnerRequest('id', request(20), card, yes.d)).outcome).toBe('paid')
    const no = deps({ confirm: async () => false })
    expect(await handleOwnerRequest('id', request(20), card, no.d)).toEqual({ outcome: 'declined', reason: 'The card owner declined' })
    expect(no.paid).toHaveLength(0)
    const later = deps({ confirm: async () => null })
    expect(await handleOwnerRequest('id', request(20), card, later.d)).toEqual({ outcome: 'waiting' })
    expect(later.paid).toHaveLength(0)
  })

  it('never pays a tampered or redirected request', async () => {
    const { d, paid } = deps()
    const s = request(3)
    const redirected = { ...s, request: { ...s.request, merchant: Keypair.random().publicKey() } }
    expect((await handleOwnerRequest('id', redirected, card, d)).outcome).toBe('declined')
    const bigger = { ...s, request: { ...s.request, amount: '40000000' } }
    expect((await handleOwnerRequest('id', bigger, card, d)).outcome).toBe('declined')
    expect(paid).toHaveLength(0)
  })

  it('signs each request once: a replay is ignored', async () => {
    const { d, paid, reports } = deps()
    const s = request(3)
    await handleOwnerRequest('id', s, card, d)
    const again = await handleOwnerRequest('id2', s, card, d)
    expect(again.outcome).toBe('declined')
    expect(paid).toHaveLength(1)
    expect(reports).toHaveLength(1) // the replay isn't even answered
  })

  it('refuses an expired request and one over the daily limit', async () => {
    const { d, paid } = deps({ now: () => Date.now() + 120_000 })
    expect((await handleOwnerRequest('id', request(3), card, d)).outcome).toBe('declined')
    const capped = deps({ getDailyRemaining: async () => 10_000_000n })
    expect(await handleOwnerRequest('id', request(3), card, capped.d)).toEqual({ outcome: 'declined', reason: 'Over the card’s daily limit.' })
    const frozen = deps({ getPolicy: async () => null })
    expect((await handleOwnerRequest('id', request(3), card, frozen.d)).outcome).toBe('declined')
    expect([...paid, ...capped.paid, ...frozen.paid]).toHaveLength(0)
  })

  it('an NTAG 424 card must send a fresh tap proof', async () => {
    // AN12196 example: UID 04DE5F1EACC040, counter 61, all-zero keys.
    const sun: CardSunConfig = { metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16), uid: '04DE5F1EACC040', lastCounter: 60 }
    const proof = { picc: 'ef963ff7828658a599f3041510671e88', cmac: '94eed9ee65337086' }
    let stored = sun
    const askOwner = vi.fn(async () => true)
    const ok = deps({ getSun: async () => stored, setSun: async (_h, c) => { stored = c }, confirm: askOwner, isKnownPayee: async () => true })
    expect((await handleOwnerRequest('id', request(3, { sun: proof }), card, ok.d)).outcome).toBe('paid')
    expect(stored.lastCounter).toBe(61)
    // A fresh proof under the auto-approve amount pays without asking.
    expect(askOwner).not.toHaveBeenCalled()
    // The same proof again (a copied tap) is refused.
    const replay = await handleOwnerRequest('id', request(3, { sun: proof }), card, ok.d)
    expect(replay).toEqual({ outcome: 'declined', reason: 'Copied or replayed tap' })
    const missing = deps({ getSun: async () => sun })
    expect((await handleOwnerRequest('id', request(3), card, missing.d)).outcome).toBe('declined')
    const forged = deps({ getSun: async () => sun })
    expect((await handleOwnerRequest('id', request(3, { sun: { ...proof, cmac: '0000000000000000' } }), card, forged.d)).outcome).toBe('declined')
  })
})

describe('NTAG 424: a request that waits for the owner is not a copied tap', () => {
  it('approves on a later poll, but the same tap under another request is still a replay', async () => {
    const sun: CardSunConfig = { metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16), uid: '04DE5F1EACC040', lastCounter: 60 }
    const proof = { picc: 'ef963ff7828658a599f3041510671e88', cmac: '94eed9ee65337086' }
    let stored = sun
    let answer: boolean | null = null // app in the background: no answer yet
    const { d, paid } = deps({ getSun: async () => stored, setSun: async (_h, c) => { stored = c }, confirm: async () => answer, isKnownPayee: async () => false })
    const req = request(3, { sun: proof })
    expect((await handleOwnerRequest('r1', req, card, d)).outcome).toBe('waiting')
    expect(stored.lastCounter).toBe(60)
    expect(stored.pending).toEqual({ id: 'r1', counter: 61 })
    // Someone replays the same tap under a new request id meanwhile.
    expect(await handleOwnerRequest('r2', request(3, { sun: proof }), card, d)).toEqual({ outcome: 'declined', reason: 'Copied or replayed tap' })
    // The owner opens the app and approves the original.
    answer = true
    expect((await handleOwnerRequest('r1', req, card, d)).outcome).toBe('paid')
    expect(paid).toHaveLength(1)
    expect(stored.lastCounter).toBe(61)
    expect(stored.pending).toBeUndefined()
  })
})

describe('anyone can ask a card for money: auto-approve needs a payee you approved before', () => {
  it('a fresh NTAG 424 tap from a new payee still asks, then that payee is remembered', async () => {
    const sun: CardSunConfig = { metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16), uid: '04DE5F1EACC040', lastCounter: 60 }
    const proof = { picc: 'ef963ff7828658a599f3041510671e88', cmac: '94eed9ee65337086' }
    const known = new Set<string>()
    const askOwner = vi.fn(async () => true)
    const { d } = deps({
      getSun: async () => sun, setSun: async () => {}, confirm: askOwner,
      isKnownPayee: async (a) => known.has(a), rememberPayee: async (a) => { known.add(a) },
    })
    expect((await handleOwnerRequest('id', request(3, { sun: proof }), card, d)).outcome).toBe('paid')
    expect(askOwner).toHaveBeenCalledTimes(1)
    expect((askOwner.mock.calls[0] as unknown[])[2]).toEqual({ newPayee: true })
    expect(known.has(merchant.publicKey())).toBe(true)
  })

  it('a declined payee is not remembered', async () => {
    const known = new Set<string>()
    const { d } = deps({ confirm: async () => false, isKnownPayee: async (a) => known.has(a), rememberPayee: async (a) => { known.add(a) } })
    expect((await handleOwnerRequest('id', request(3), card, d)).outcome).toBe('declined')
    expect(known.size).toBe(0)
  })
})

describe('card payment notices (issue #H)', () => {
  const ev = (deviceHash: string, amount: bigint): NoirEvent => ({
    type: 'payment.authorized', deviceHash, merchant: merchant.publicKey(), amount,
    id: `e-${deviceHash.slice(0, 2)}`, contractId: 'C', ledger: 1, ledgerClosedAt: '', txHash: 't',
  })
  it('one notice per payment from my cards only', () => {
    const notices = cardPaymentNotices([ev(HASH, 125_000_000n), ev('cd'.repeat(32), 1n), null], new Map([[HASH, 'Daily Carry']]))
    expect(notices).toHaveLength(1)
    expect(notices[0].title).toBe('Daily Carry paid 12.5 XLM')
    expect(notices[0].body).toMatch(/Freeze/)
  })
})

describe('daily limit in the agent policy (issue #D)', () => {
  it('adds a 24-hour period cap and lowers a per-payment cap above it', () => {
    expect(buildAgentPolicy({ maxAmountXlm: 10, dailyXlm: 50 })).toMatchObject({ maxAmountStroops: 100_000_000n, dailyCapStroops: 500_000_000n })
    expect(buildAgentPolicy({ maxAmountXlm: 100_000, dailyXlm: 200 }).maxAmountStroops).toBe(2_000_000_000n)
    expect(buildAgentPolicy({ maxAmountXlm: 0, dailyXlm: 200 }).maxAmountStroops).toBe(2_000_000_000n)
    expect(buildAgentPolicy({ maxAmountXlm: 10 }).dailyCapStroops).toBe(0n)
    expect(() => buildAgentPolicy({ dailyXlm: -1 })).toThrow()
  })
})

describe('NDEF URL from a tapped card', () => {
  it('reads the first URI record', () => {
    const url = 'noir.example/t?picc_data=EF96&cmac=94EE'
    const payload = [0x04, ...Array.from(url, (c) => c.charCodeAt(0))]
    expect(firstNdefUrl([{ tnf: 1, type: [0x55], payload }])).toBe(`https://${url}`)
    expect(firstNdefUrl([{ tnf: 1, type: [0x54], payload: [2, 101, 110, 104, 105] }])).toBeUndefined()
    expect(firstNdefUrl(undefined)).toBeUndefined()
  })
})

describe('NTAG 424 setup from one tap', () => {
  const url = 'https://noir.example/t?picc_data=EF963FF7828658A599F3041510671E88&cmac=94EED9EE65337086'
  it('checks the keys against the tap and stores the UID and counter', () => {
    expect(sunConfigFromTap({ metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16) }, url))
      .toEqual({ metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16), uid: '04de5f1eacc040', lastCounter: 61 })
  })
  it('refuses wrong keys, short keys and a card with no proof', () => {
    expect(() => sunConfigFromTap({ metaReadKey: '11'.repeat(16), fileReadKey: '00'.repeat(16) }, url)).toThrow(/don’t match/)
    expect(() => sunConfigFromTap({ metaReadKey: '00', fileReadKey: '00'.repeat(16) }, url)).toThrow(/32 hexadecimal/)
    expect(() => sunConfigFromTap({ metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16) }, undefined)).toThrow(/tap proof/)
  })
})
