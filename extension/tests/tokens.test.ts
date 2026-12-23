import { describe, expect, it, vi } from 'vitest'
import { Asset, Keypair, Networks } from '@stellar/stellar-sdk'
import { Noir, parsePaymentRequest, toActivity } from '../src/shared/noir'
import { CARD_LIMITS, USDC_ISSUER, limitText, moneyList, pickCardToken, tokenInfo, tokenOf, wrongUnit, type Unit } from '../src/shared/tokens'

const USDC = tokenOf('USDC').contract
const XLM = tokenOf('XLM').contract
const OTHER = new Asset('EURC', USDC_ISSUER).contractId(Networks.TESTNET)
const HASH = 'ab'.repeat(32)

describe('card token', () => {
  it('knows the Testnet contracts', () => {
    expect(XLM).toBe('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC')
    expect(USDC).toBe(new Asset('USDC', USDC_ISSUER).contractId(Networks.TESTNET))
    expect(tokenInfo(OTHER)).toMatchObject({ unit: null, label: `${OTHER.slice(0, 4)}…${OTHER.slice(-4)}` })
  })
  it('funded escrow wins, then the policy, then the last escrow token, else USDC', () => {
    expect(pickCardToken({ escrowToken: XLM, escrow: 1n, policyAsset: USDC }).unit).toBe('XLM')
    expect(pickCardToken({ escrowToken: XLM, escrow: 0n, policyAsset: USDC }).unit).toBe('USDC')
    expect(pickCardToken({ escrowToken: XLM, escrow: 0n, policyAsset: null }).unit).toBe('XLM')
    expect(pickCardToken({ escrowToken: null, escrow: 0n, policyAsset: XLM }).unit).toBe('XLM')
    expect(pickCardToken({ escrowToken: null, escrow: 0n, policyAsset: null }).unit).toBe('USDC')
  })
  it('refuses a tap in another token', () => {
    expect(wrongUnit(tokenOf('USDC'), 'USDC')).toBeNull()
    expect(wrongUnit(tokenOf('XLM'), 'USDC')).toMatch(/pays in XLM, not USDC\. Nothing was charged/)
    expect(wrongUnit(tokenInfo(OTHER), 'USDC')).toMatch(/can’t be taken here/)
  })
  it('never calls missing limits "no limit"', () => {
    expect(limitText(undefined, undefined, 'a day', 'No limit')).toBe('Not set')
    expect(limitText(0n, USDC, 'a day', 'No limit')).toBe('No limit')
    expect(limitText(1_000_000_000n, USDC, 'per payment', 'No limit')).toBe('100 USDC per payment')
  })
  it('never adds different tokens together', () => {
    expect(moneyList([{ amount: 2, label: 'USDC' }, { amount: 3, label: 'XLM' }, { amount: 1, label: 'USDC' }, { amount: 0, label: 'XLM' }])).toBe('3 USDC and 3 XLM')
  })
  it('reads USDC links with the right issuer only, and USDC history rows', () => {
    const G = Keypair.random().publicKey()
    const link = (issuer: string) => parsePaymentRequest(`web+stellar:pay?destination=${G}&amount=2&asset_code=USDC&asset_issuer=${issuer}`)
    expect(link(USDC_ISSUER)).toEqual({ destination: G, amount: '2', unit: 'USDC' })
    expect(link(G)).toBeNull()
    expect(toActivity({
      id: '1', created_at: '', transaction_hash: 'h', type: 'invoke_host_function',
      asset_balance_changes: [{ from: G, to: 'C', amount: '5', asset_type: 'credit_alphanum4', asset_code: 'USDC' }],
    }, G)).toMatchObject({ amount: 5, asset: 'USDC' })
  })
})

/** A Noir whose chain is a small object; `calls` records every write in order. */
function fake(o: { unit?: Unit; policyAsset?: string | null; escrow?: bigint; usdc?: number | null; owner?: string; fail?: string } = {}) {
  const wallet = Keypair.random()
  const agent = Keypair.random()
  const me = wallet.publicKey()
  const n = new Noir('TESTNET')
  const calls: Record<string, unknown>[] = []
  const st = { escrow: o.escrow ?? 0n, policyAsset: o.policyAsset === undefined ? tokenOf(o.unit ?? 'USDC').contract : o.policyAsset, usdc: o.usdc === undefined ? 50 : o.usdc, pending: 0n }
  const c = n.client
  vi.spyOn(c, 'getDevice').mockImplementation(async () => ({ owner: me, agent: agent.publicKey(), active: true, createdAt: null }))
  vi.spyOn(c, 'getPolicy').mockImplementation(async () => st.policyAsset === null ? null
    : { agent: agent.publicKey(), asset: st.policyAsset, maxAmount: 1_000_000_000n, expiresAt: null, periodSecs: 86_400, periodCap: 5_000_000_000n })
  vi.spyOn(c, 'getEscrowBalance').mockImplementation(async () => st.escrow)
  vi.spyOn(c, 'getEscrowToken').mockImplementation(async () => (o.unit ? tokenOf(o.unit).contract : null))
  vi.spyOn(c, 'getPendingBalance').mockImplementation(async (_m, token) => (token === USDC ? st.pending : 0n))
  vi.spyOn(c, 'checkPayment').mockImplementation(async (p) => (p.amount > 1_000_000_000n ? { ok: false, reason: 'over_limit' } : { ok: true }))
  vi.spyOn(n, 'escrowOwner').mockImplementation(async () => o.owner ?? me)
  vi.spyOn(n, 'tapFee').mockResolvedValue(20)
  vi.spyOn(n, 'account').mockImplementation(async () => ({
    exists: true, xlm: 100, subentries: 0, tokens: st.usdc === null ? [] : [{ code: 'USDC', issuer: USDC_ISSUER, amount: st.usdc }],
  }))
  vi.spyOn(n, 'pay').mockImplementation(async () => { calls.push({ kind: 'payXlm' }); return 'h' })
  const priv = n as unknown as { op: unknown; submitClassic: unknown }
  priv.op = async (_kp: Keypair, op: { kind: string }) => {
    if (o.fail === op.kind) throw new Error('boom')
    calls.push(op)
    if (op.kind === 'claim') st.pending = st.pending > 25n ? st.pending - 25n : 0n
    return 'hash'
  }
  priv.submitClassic = async () => { calls.push({ kind: 'trustline' }); st.usdc = 0; return 'hash' }
  return { n, wallet, agent, calls, st, kinds: () => calls.map((x) => x.kind) }
}

describe('card operations use the card’s token', () => {
  it('links a USDC card with the app’s limits by default, XLM on request', async () => {
    for (const unit of [undefined, 'XLM'] as (Unit | undefined)[]) {
      const f = fake({ policyAsset: null })
      await f.n.link({ wallet: f.wallet, seed: new Uint8Array(64), deviceHash: HASH, unit })
      const l = CARD_LIMITS[unit ?? 'USDC']
      expect(f.calls[0]).toMatchObject({
        kind: 'registerAgent', asset: tokenOf(unit ?? 'USDC').contract, maxAmount: BigInt(l.perPayment) * 10_000_000n, periodCap: BigInt(l.daily) * 10_000_000n, periodSecs: 86_400,
      })
    }
  })
  it('funds and withdraws USDC, and says when the wallet has none', async () => {
    const f = fake({ unit: 'USDC', escrow: 50_000_000n })
    await f.n.fundEscrow(f.wallet, HASH, 5, USDC)
    await f.n.withdrawEscrow(f.wallet, HASH, 2, USDC)
    expect(f.calls).toMatchObject([{ kind: 'fundEscrow', token: USDC, amount: 50_000_000n }, { kind: 'defundEscrow', token: USDC, amount: 20_000_000n }])
    await expect(f.n.fundEscrow(f.wallet, HASH, 51)).rejects.toThrow(/Not enough USDC: your wallet has 50 USDC/)
    await expect(f.n.withdrawEscrow(f.wallet, HASH, 6)).rejects.toThrow(/Only 5 USDC/)
    const none = fake({ usdc: null })
    await expect(none.n.fundEscrow(none.wallet, HASH, 1)).rejects.toThrow(/doesn’t hold USDC yet/)
    expect(none.calls).toEqual([])
  })
  it('moves nothing when the card changed token since the screen was drawn', async () => {
    const f = fake({ unit: 'XLM', escrow: 1n })
    await expect(f.n.fundEscrow(f.wallet, HASH, 5, USDC)).rejects.toThrow(/now uses XLM, not USDC\. Nothing was moved/)
    expect(f.calls).toEqual([])
  })
  it('charges only in the card’s token, adding the receiver’s trustline first', async () => {
    const f = fake({ unit: 'USDC', escrow: 100_000_000n, usdc: null })
    await expect(f.n.charge(f.wallet, f.agent, HASH, 5, 'XLM')).rejects.toThrow(/pays in USDC, not XLM\. Nothing was charged/)
    await expect(f.n.charge(f.wallet, f.agent, HASH, 101, 'USDC')).rejects.toThrow(/limit of 100 USDC per payment/)
    expect(f.calls).toEqual([])
    await f.n.charge(f.wallet, f.agent, HASH, 5, 'USDC')
    expect(f.calls).toMatchObject([{ kind: 'trustline' }, { kind: 'pay', asset: USDC, amount: 50_000_000n, recipient: f.wallet.publicKey() }])
  })
  it('checks the fee of the payment being made, not of another kind', async () => {
    const f = fake({ unit: 'USDC', escrow: 100_000_000n })
    await f.n.charge(f.wallet, f.agent, HASH, 1, 'USDC')
    expect(vi.mocked(f.n.tapFee).mock.lastCall?.[4]).toEqual({ kind: 'pay', address: f.wallet.publicKey() })
    const shop = Keypair.random().publicKey()
    await f.n.authorize(f.agent, HASH, shop, 1, 'USDC')
    expect(vi.mocked(f.n.tapFee).mock.lastCall?.[4]).toEqual({ kind: 'authorize', address: shop })
    vi.mocked(f.n.tapFee).mockResolvedValue(120)
    expect(await f.n.tapCheck(HASH, f.agent.publicKey(), 1, 'USDC')).toMatch(/needs up to 120\.00 XLM .*tap balance wasn’t touched/)
  })
  it('refuses a frozen card and one whose limits are in another token', async () => {
    const frozen = fake({ policyAsset: null })
    expect(await frozen.n.tapCheck(HASH, frozen.agent.publicKey(), 1, 'USDC')).toMatch(/frozen/)
    const mixed = fake({ unit: 'XLM', escrow: 10n, policyAsset: USDC })
    vi.spyOn(mixed.n.client, 'checkPayment').mockResolvedValue({ ok: false, reason: 'wrong_asset' })
    expect(await mixed.n.tapCheck(HASH, mixed.agent.publicKey(), 1, 'XLM')).toMatch(/holds XLM but its limits are set in USDC/)
  })
  it('an unreadable policy is an error, never a guess', async () => {
    const f = fake()
    vi.spyOn(f.n.client, 'getPolicy').mockRejectedValue(new Error('offline'))
    await expect(f.n.card(HASH, f.wallet.publicKey())).rejects.toThrow('offline')
    await expect(f.n.fundEscrow(f.wallet, HASH, 1)).rejects.toThrow('offline')
    expect(f.calls).toEqual([])
  })
  it('claims one token at a time until nothing is left', async () => {
    const f = fake()
    f.st.pending = 60n
    expect(await f.n.pendingClaims('G')).toEqual([{ unit: 'USDC', amount: 60 / 1e7 }])
    expect(await f.n.claim(f.wallet, 'USDC')).toMatchObject({ amount: 60 / 1e7, unit: 'USDC', left: 0 })
    expect(f.calls).toMatchObject([1, 2, 3].map(() => ({ kind: 'claim', token: USDC })))
    await expect(f.n.claim(f.wallet, 'XLM')).rejects.toThrow(/No XLM is waiting/)
  })
  it('switches token only while the tap balance is empty', async () => {
    const f = fake({ unit: 'USDC', escrow: 5n })
    await expect(f.n.setPolicy(f.wallet, HASH, 10, 0, 50, 'XLM')).rejects.toThrow(/holds USDC\. Withdraw/)
    expect(f.calls).toEqual([])
    const e = fake({ unit: 'USDC' })
    await e.n.setPolicy(e.wallet, HASH, 10, 0, 50, 'XLM')
    expect(e.calls).toMatchObject([{ kind: 'revokeAgent' }, { kind: 'registerAgent', asset: XLM }])
  })
  it('says the card is frozen when only the new limits failed', async () => {
    const f = fake({ unit: 'USDC', fail: 'registerAgent' })
    await expect(f.n.setPolicy(f.wallet, HASH, 10, 0, 50)).rejects.toThrow(/frozen for now\. Its tap balance is safe/)
  })
})

describe('unlink', () => {
  it('sweeps the escrow in its own token and removes the card last', async () => {
    const f = fake({ unit: 'USDC', escrow: 30_000_000n, usdc: null })
    expect(await f.n.unlink(f.wallet, HASH, f.agent)).toMatchObject({ escrowReturned: 3, token: 'USDC' })
    expect(f.kinds()).toEqual(['trustline', 'revokeAgent', 'sweepOnRevoke', 'payXlm', 'revokeDevice'])
    expect(f.calls[2]).toMatchObject({ token: USDC })
  })
  it('keeps the card registered when a step fails, so a retry can finish', async () => {
    const f = fake({ unit: 'USDC', escrow: 30_000_000n, fail: 'sweepOnRevoke' })
    await expect(f.n.unlink(f.wallet, HASH, f.agent)).rejects.toThrow(/returning its USDC\. Nothing is lost/)
    expect(f.kinds()).toEqual(['revokeAgent'])
  })
  it('leaves a previous owner’s balance alone', async () => {
    const f = fake({ unit: 'USDC', escrow: 30_000_000n, owner: Keypair.random().publicKey() })
    expect(await f.n.unlink(f.wallet, HASH, null)).toMatchObject({ escrowReturned: 0 })
    expect(f.kinds()).toEqual(['revokeAgent', 'revokeDevice'])
  })
})
