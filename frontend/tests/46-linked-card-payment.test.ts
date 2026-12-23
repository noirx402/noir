import { describe, it, expect, vi, beforeEach } from 'vitest'

const svc = vi.hoisted(() => ({
  networkName: 'testnet', getBalanceStrict: vi.fn(), changeTrust: vi.fn(), fundAccount: vi.fn(),
  invalidateBalance: vi.fn(), submitPayment: vi.fn(), setNetwork: vi.fn(), readContract: vi.fn(),
}))
vi.mock('@/services/stellar-service', () => ({ stellarService: svc }))
vi.mock('@/services/wallet', () => ({ walletService: { loadKeys: async () => ({ stellarSecret: 'SOWNER', stellarPublic: 'GOWNER' }) } }))

import { x402, tokenContractOf, defaultCardAsset } from '@/domain/x402'
import { payFromLinkedCard, pendingToClaim, requestAsset, walletAccepts, toStroops, chargeToken, CardRefusedError, type ChargeUnit } from '@/lib/linkedCardPayment'
import { useAppStore } from '@/store/useAppStore'

const usdc = defaultCardAsset() as { code: string; issuer: string }
const USDC = tokenContractOf(usdc)
const XLM = tokenContractOf('native')
const device = { id: 'd1', label: 'Black card', deviceUidHash: 'aa'.repeat(32), agentPublicKey: 'GAGENT', status: 'active' } as any

/** Balances by account. The wallet already holds USDC and the agent has fee XLM unless a test says otherwise. */
let accounts: Record<string, any>
const policy = { agent: 'GAGENT', asset: USDC, maxAmountStroops: toStroops(100), expiresAt: 0n, dailyCapStroops: toStroops(500), periodSecs: 86_400 }
const card = (o: { token?: string; balance?: bigint; policy?: any; left?: bigint | null; index?: number | null } = {}) => {
  vi.spyOn(x402, 'cardToken').mockResolvedValue(o.token ?? USDC)
  vi.spyOn(x402, 'getEscrowBalance').mockResolvedValue(o.balance ?? toStroops(50))
  vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue(o.policy === undefined ? policy : o.policy)
  vi.spyOn(x402, 'getDailyRemaining').mockResolvedValue({ remaining: o.left === undefined ? toStroops(500) : o.left, resetsAt: null })
  vi.spyOn(x402, 'resolveAgentIndex').mockResolvedValue(o.index === undefined ? 3 : o.index)
  return {
    pay: vi.spyOn(x402, 'authorizeFromEscrow').mockResolvedValue('hash1'),
    agentPay: vi.spyOn(x402, 'payWithAgent'),
  }
}
const charge = (amount: string | number, unit: ChargeUnit = 'USDC') =>
  payFromLinkedCard({ device, unit, amountStroops: toStroops(amount), receiptTitle: 'Tap payment received' })
const txs = () => useAppStore.getState().transactions

/** Refused before signing: no payment, no trustline, nothing in Activity. */
async function refused(attempt: () => Promise<unknown>, spies: ReturnType<typeof card>, message: RegExp, fix?: string) {
  spies.pay.mockClear()
  const e: any = await attempt().then(() => { throw new Error('was charged') }, (x) => x)
  expect(e).toBeInstanceOf(CardRefusedError)
  expect(e.message).toMatch(message)
  expect(e.fix).toBe(fix)
  expect(spies.pay).not.toHaveBeenCalled()
  expect(spies.agentPay).not.toHaveBeenCalled()
  expect(svc.submitPayment).not.toHaveBeenCalled()
  expect(svc.changeTrust).not.toHaveBeenCalled()
  expect(txs()).toEqual([])
}

beforeEach(() => {
  vi.restoreAllMocks()
  svc.networkName = 'testnet'
  accounts = {
    GOWNER: { xlm: 20, subentryCount: 1, tokens: [{ ...usdc, balance: '1' }] },
    GAGENT: { xlm: 3, subentryCount: 0, tokens: [] },
  }
  svc.getBalanceStrict.mockReset().mockImplementation(async (pub: string) => accounts[pub] ?? { xlm: 0, subentryCount: 0, tokens: [] })
  svc.changeTrust.mockReset().mockResolvedValue({ hash: 'trust' })
  svc.fundAccount.mockReset().mockResolvedValue(false)
  svc.submitPayment.mockReset()
  svc.invalidateBalance.mockReset()
  useAppStore.setState({ transactions: [], pendingTxHashes: [] })
})

describe('a tap on a card linked on this phone', () => {
  it('pays from the tap balance in the card’s token, never from the agent’s own XLM', async () => {
    const s = card()
    const r = await charge('12.5')
    expect(s.pay).toHaveBeenCalledExactlyOnceWith({ agentIndex: 3, deviceHashHex: device.deviceUidHash, merchant: 'GOWNER', amountStroops: 125_000_000n, token: USDC })
    expect(s.agentPay).not.toHaveBeenCalled()
    expect(r).toMatchObject({ hash: 'hash1', unconfirmed: false, receipt: { assetCode: 'USDC', amountCents: 1250, status: 'pending', title: 'Tap payment received' } })
    expect(txs()[0]).toMatchObject({ assetCode: 'USDC', amountCents: 1250, status: 'pending', stellarTxHash: 'hash1', deviceId: device.deviceUidHash })
    expect(useAppStore.getState().pendingTxHashes).toEqual(['hash1'])
  })

  it('charges an XLM card in XLM, to the last stroop, with no trustline', async () => {
    const s = card({ token: XLM, policy: { ...policy, asset: XLM } })
    accounts.GOWNER.tokens = []
    const r = await charge('0.0000007', 'XLM')
    expect(s.pay.mock.calls[0][0]).toMatchObject({ amountStroops: 7n, token: XLM })
    expect(svc.changeTrust).not.toHaveBeenCalled()
    expect(r.receipt.assetCode).toBe('XLM')
  })

  it('adds the USDC trustline to the receiving wallet first; if that fails, nothing is charged', async () => {
    accounts.GOWNER.tokens = []
    let s = card()
    await charge(5)
    expect(svc.changeTrust).toHaveBeenCalledWith({ sourceSecret: 'SOWNER', ...usdc })
    expect(svc.changeTrust.mock.invocationCallOrder[0]).toBeLessThan(s.pay.mock.invocationCallOrder[0])

    vi.restoreAllMocks()
    s = card()
    s.pay.mockClear()
    svc.changeTrust.mockResolvedValue({ error: 'low reserve' })
    await expect(charge(5)).rejects.toThrow(/Add USDC to your wallet.*Nothing was charged/)
    expect(s.pay).not.toHaveBeenCalled()
  })
})

describe('refused before anything is signed', () => {
  it('a card that pays in the other token, either way round', async () => {
    expect(chargeToken('USDC')).not.toBe(chargeToken('XLM'))
    await refused(() => charge(10, 'XLM'), card(), /pays in USDC, not XLM\. Nothing was charged/)
    await refused(() => charge(10, 'USDC'), card({ token: XLM, policy: { ...policy, asset: XLM } }), /pays in XLM, not USDC/)
  })
  it('an empty or short tap balance points to Add to tap balance', async () => {
    await refused(() => charge(10), card({ balance: 0n }), /tap balance is empty/, 'escrow')
    await refused(() => charge(10), card({ balance: toStroops('9.5') }), /only 9\.5 USDC/, 'escrow')
  })
  it('over the per-payment or daily limit', async () => {
    await refused(() => charge('100.0000001'), card({ balance: toStroops(1000) }), /limit of 100 USDC per payment/)
    await refused(() => charge(10), card({ left: toStroops(4) }), /still pay 4 USDC today/)
  })
  it('a frozen or expired card', async () => {
    await refused(() => charge(10), card({ policy: null }), /frozen or not authorized/)
    await refused(() => charge(10), card({ policy: { ...policy, expiresAt: 1n } }), /expired/)
  })
  it('a card whose agent key isn’t on this phone', async () => {
    await refused(() => charge(10), card({ index: null }), /agent key isn’t on this phone/)
  })
  it('an agent account that is missing or can’t pay the network fee', async () => {
    svc.networkName = 'mainnet'
    // Mainnet tokens differ, so resolve them after switching.
    const main = { token: chargeToken('USDC'), policy: { ...policy, asset: chargeToken('USDC') } }
    delete accounts.GAGENT
    await refused(() => charge(10), card(main), /needs a little XLM for network fees/, 'topup')
    expect(svc.fundAccount).not.toHaveBeenCalled()
    accounts.GAGENT = { xlm: 1, subentryCount: 0, tokens: [] }
    await refused(() => charge(10), card(main), /network fees/, 'topup')
  })
  it('on Testnet a missing agent account is opened by Friendbot', async () => {
    delete accounts.GAGENT
    svc.fundAccount.mockResolvedValue(true)
    const s = card()
    await charge(10)
    expect(svc.fundAccount).toHaveBeenCalledWith('GAGENT')
    expect(s.pay).toHaveBeenCalledOnce()
  })
  it('Stellar can’t be read: not mistaken for an empty or frozen card', async () => {
    const s = card()
    vi.spyOn(x402, 'getEscrowBalance').mockRejectedValue(new Error('Network request failed'))
    await refused(() => charge(10), s, /Couldn’t check the card.*nothing was charged.*No connection/)
  })
})

describe('after submitting', () => {
  it('the contract’s own refusal is Failed, in plain words', async () => {
    card().pay.mockRejectedValue(new Error('Simulation error: HostError: Error(Contract, #12)'))
    await expect(charge(10)).rejects.toThrow('This is over the card’s daily limit.')
    expect(txs()[0]).toMatchObject({ status: 'failed', assetCode: 'USDC', errorMessage: 'This is over the card’s daily limit.' })
  })
  it('a network fee the agent can’t cover: nothing charged, says how much XLM is needed', async () => {
    card().pay.mockRejectedValue(Object.assign(new Error('Transaction error: txInsufficientBalance'), { feeNeededXlm: 39.572421 }))
    const e: any = await charge(10).catch((x) => x)
    expect(e).toBeInstanceOf(CardRefusedError)
    expect(e).toMatchObject({ fix: 'topup', message: expect.stringContaining('up to 39.58 XLM') })
    expect(txs()).toEqual([])
  })
  it('no answer from Stellar stays Pending with its hash and is never called failed', async () => {
    card().pay.mockRejectedValue(Object.assign(new Error('timed out'), { unconfirmedHash: 'h9' }))
    const r = await charge(10)
    expect(r).toMatchObject({ hash: 'h9', unconfirmed: true, receipt: { title: 'Payment not confirmed', status: 'pending', assetCode: 'USDC' } })
    expect(txs()[0]).toMatchObject({ status: 'pending', stellarTxHash: 'h9' })
    expect(useAppStore.getState().pendingTxHashes).toEqual(['h9'])
  })
})

describe('XLM already in the agent’s account', () => {
  it('goes back to the owner, less what is kept for fees; a revoke never wipes the key while it can’t', async () => {
    const { Keypair } = await import('@stellar/stellar-sdk')
    const { secureSetItem, secureGetItem } = await import('@/services/secureStorage')
    const agent = Keypair.random()
    await secureSetItem('x402.agent.7.secret', agent.secret())
    accounts[agent.publicKey()] = { xlm: 30, subentryCount: 0, tokens: [] }
    svc.submitPayment.mockResolvedValue({ hash: 'sweep' })
    expect(await x402.sweepAgentFunds('GOWNER', 7, 1)).toEqual({ hash: 'sweep' })
    expect(svc.submitPayment).toHaveBeenCalledWith(expect.objectContaining({ destination: 'GOWNER', amount: '28' }))

    svc.getBalanceStrict.mockRejectedValue(new Error('Network request failed'))
    expect(await x402.retireAgent(7, 'GOWNER')).toHaveProperty('error')
    expect(await secureGetItem('x402.agent.7.secret')).toBe(agent.secret())
  })
})

describe('payments waiting to be claimed', () => {
  it('shows each token in its own unit, not raw units labelled XLM', async () => {
    vi.spyOn(x402, 'getPendingBalance').mockImplementation(async (_m, _i, token) => (token === USDC ? 25_0000000 : 3_5000000))
    expect(await pendingToClaim('GSHOP')).toBe('25.00 USDC and 3.50 XLM')
  })
  it('is null when nothing is waiting', async () => {
    vi.spyOn(x402, 'getPendingBalance').mockResolvedValue(0)
    expect(await pendingToClaim('GSHOP')).toBeNull()
  })
  it('decodes the contract’s i128, so a waiting payment is never NaN (and never hidden)', async () => {
    vi.restoreAllMocks()
    const { nativeToScVal } = await import('@stellar/stellar-sdk')
    const { AppConfig } = await import('@/constants/config')
    vi.spyOn(AppConfig.stellar, 'paymentEscrowContract', 'get').mockReturnValue('CDGWVPYSBTTXPDLX667MGNVQGNEZHHLUKTLOIXWWOBOT5TUOFAMARH5S')
    svc.readContract.mockResolvedValueOnce(nativeToScVal(25_0000000n, { type: 'i128' }))
    const shop = 'GCKALDC3ID3CZ5OMS445IMSHXM2JLK6QGUESLKBWDO4GLDFA2J55MQUW'
    expect(await x402.getPendingBalance(shop, undefined, USDC)).toBe(25_0000000)
    svc.readContract.mockResolvedValueOnce(nativeToScVal(0n, { type: 'i128' }))
    expect(await x402.getPendingBalance(shop, undefined, USDC)).toBe(0)
    vi.restoreAllMocks()
  })
})

describe('QR requests', () => {
  it('ask for the chosen token by code and issuer, only when the wallet can hold it', () => {
    expect(requestAsset('USDC')).toEqual(usdc)
    expect(requestAsset('XLM')).toEqual({ code: 'XLM' })
    expect(walletAccepts('USDC', [])).toBe(false)
    expect(walletAccepts('USDC', [{ code: 'USDC', issuer: 'GFAKE' }])).toBe(false)
    expect(walletAccepts('USDC', [usdc])).toBe(true)
    expect(walletAccepts('XLM', [])).toBe(true)
  })
})
