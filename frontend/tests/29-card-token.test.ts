import { describe, it, expect, vi, beforeEach } from 'vitest'

const store = new Map<string, string>()
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: vi.fn(async (k: string) => store.get(k) ?? null),
  secureSetItem: vi.fn(async (k: string, v: string) => { store.set(k, v) }),
  secureDeleteItem: vi.fn(async (k: string) => { store.delete(k) }),
}))
vi.mock('@/services/stellar-service', () => ({
  stellarService: {
    networkName: 'testnet',
    getBalanceStrict: vi.fn(),
    invokeContractAndWait: vi.fn().mockResolvedValue('hash'),
    invokeContract: vi.fn(),
    readContract: vi.fn(),
    invalidateBalance: vi.fn(),
    walletAddressScVal: vi.fn().mockReturnValue({}),
    deviceHashScVal: vi.fn().mockReturnValue({}),
  },
}))

const USDC = { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' }

async function setup() {
  const sdk = await import('@stellar/stellar-sdk')
  const { stellarService } = await import('@/services/stellar-service')
  const mod = await import('@/domain/x402')
  const { AppConfig } = await import('@/constants/config')
  vi.spyOn(AppConfig.stellar, 'paymentEscrowContract', 'get').mockReturnValue('CESCROW')
  vi.spyOn(AppConfig.stellar, 'agentRegistryContract', 'get').mockReturnValue('CAGENT')
  vi.spyOn(AppConfig.stellar, 'deviceRegistryContract', 'get').mockReturnValue('CDEVICE')
  return { sdk, svc: stellarService as any, ...mod }
}

describe('card token (USDC by default)', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('defaults new cards to USDC and labels tokens', async () => {
    const { defaultCardAsset, tokenContractOf, tokenLabel, assetOfToken, x402 } = await setup()
    expect(defaultCardAsset()).toEqual(USDC)
    expect(tokenLabel(tokenContractOf(USDC))).toBe('USDC')
    expect(tokenLabel(x402.xlmToken())).toBe('XLM')
    expect(assetOfToken(x402.xlmToken())).toBe('native')
    expect(assetOfToken('C' + 'A'.repeat(55))).toBeNull()
    expect(tokenContractOf(USDC)).not.toBe(x402.xlmToken())
  })

  it('reads the escrow’s token first, then the policy’s, then USDC', async () => {
    const { x402, tokenContractOf } = await setup()
    const esc = vi.spyOn(x402, 'getEscrowToken')
    const pol = vi.spyOn(x402, 'getAgentPolicy')
    esc.mockResolvedValueOnce(x402.xlmToken())
    expect(await x402.cardToken('f'.repeat(64), 'G')).toBe(x402.xlmToken())
    esc.mockResolvedValueOnce(null); pol.mockResolvedValueOnce({ asset: x402.xlmToken() } as any)
    expect(await x402.cardToken('f'.repeat(64), 'G')).toBe(x402.xlmToken())
    esc.mockResolvedValueOnce(null); pol.mockResolvedValueOnce(null)
    expect(await x402.cardToken('f'.repeat(64), 'G')).toBe(tokenContractOf(USDC))
  })

  it('funds a USDC card from the wallet’s USDC, not its XLM', async () => {
    const { sdk, svc, x402, tokenContractOf } = await setup()
    vi.spyOn(x402, 'getDeviceOwnership').mockResolvedValue({ status: 'mine', owner: 'G', agent: '', createdAt: null, active: true } as any)
    vi.spyOn(x402, 'getEscrowToken').mockResolvedValue(null)
    vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue(null)
    const secret = sdk.Keypair.random().secret()

    svc.getBalanceStrict.mockResolvedValue({ xlm: 1000, subentryCount: 0, tokens: [] })
    await expect(x402.fundEscrow({ walletSecret: secret, deviceHashHex: 'f'.repeat(64), amountXlm: 5 })).rejects.toThrow(/Add USDC/)

    svc.getBalanceStrict.mockResolvedValue({ xlm: 1000, subentryCount: 1, tokens: [{ ...USDC, balance: '3.0000000', limit: '1000' }] })
    await expect(x402.fundEscrow({ walletSecret: secret, deviceHashHex: 'f'.repeat(64), amountXlm: 5 })).rejects.toThrow(/You have 3 USDC/)
    expect(svc.invokeContractAndWait).not.toHaveBeenCalled()

    svc.getBalanceStrict.mockResolvedValue({ xlm: 1000, subentryCount: 1, tokens: [{ ...USDC, balance: '30.0000000', limit: '1000' }] })
    await x402.fundEscrow({ walletSecret: secret, deviceHashHex: 'f'.repeat(64), amountXlm: 5 })
    const call = svc.invokeContractAndWait.mock.calls[0][0]
    expect(call.method).toBe('fund_escrow')
    expect(sdk.scValToNative(call.args[0])).toBe(tokenContractOf(USDC))
    expect(sdk.scValToNative(call.args[3])).toBe(50_000_000n)
  })

  it('a failed balance read is not reported as "Add USDC" or insufficient funds', async () => {
    const { sdk, svc, x402 } = await setup()
    vi.spyOn(x402, 'getDeviceOwnership').mockResolvedValue({ status: 'mine', owner: 'G', agent: '', createdAt: null, active: true } as any)
    vi.spyOn(x402, 'getEscrowToken').mockResolvedValue(null)
    vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue(null)
    svc.invokeContractAndWait.mockClear()
    svc.getBalanceStrict.mockRejectedValue(Object.assign(new Error('Request timed out'), { response: { status: 504 } }))
    const err = await x402.fundEscrow({ walletSecret: sdk.Keypair.random().secret(), deviceHashHex: 'f'.repeat(64), amountXlm: 5 }).catch((e) => e)
    expect(err.message).toMatch(/Couldn’t check your balance/)
    expect(err.message).not.toMatch(/Add USDC|insufficient/i)
    expect(svc.invokeContractAndWait).not.toHaveBeenCalled()
  })

  it('claims each token in turn and skips one with nothing pending', async () => {
    const { sdk, svc, x402 } = await setup()
    svc.invokeContractAndWait
      .mockRejectedValueOnce(new Error('HostError: Error(Contract, #5)'))
      .mockResolvedValueOnce('usdc-claim')
    expect(await x402.claimPayments(sdk.Keypair.random().secret())).toBe('usdc-claim')
    svc.invokeContractAndWait.mockRejectedValue(new Error('HostError: Error(Contract, #5)'))
    await expect(x402.claimPayments(sdk.Keypair.random().secret())).rejects.toThrow(/Nothing to collect/)
  })

  it('pays the payee straight away, and uses authorize on an escrow without pay()', async () => {
    const { sdk, svc, x402, isMissingFunction } = await setup()
    const agent = sdk.Keypair.random()
    store.set('x402.agent.7.secret', agent.secret())
    const shop = sdk.Keypair.random().publicKey()
    const p = { agentIndex: 7, deviceHashHex: 'f'.repeat(64), merchant: shop, amountStroops: 10n, token: x402.xlmToken() }

    svc.invokeContract.mockReset().mockResolvedValueOnce('pay-hash')
    expect(await x402.authorizeFromEscrow(p)).toBe('pay-hash')
    expect(svc.invokeContract.mock.calls[0][0].method).toBe('pay')

    svc.invokeContract.mockReset()
      .mockRejectedValueOnce(new Error('HostError: Error(WasmVm, MissingValue) "trying to invoke non-existent contract function", pay'))
      .mockResolvedValueOnce('auth-hash')
    expect(await x402.authorizeFromEscrow(p)).toBe('auth-hash')
    expect(svc.invokeContract.mock.calls.map((c: any[]) => c[0].method)).toEqual(['pay', 'authorize'])
    // Both tries used the same nonce: the first never reached the network.
    const nonces = svc.invokeContract.mock.calls.map((c: any[]) => sdk.scValToNative(c[0].args[5]))
    expect(nonces[0]).toBe(nonces[1])

    // Any other failure is not retried.
    svc.invokeContract.mockReset().mockRejectedValueOnce(new Error('HostError: Error(Contract, #3)'))
    await expect(x402.authorizeFromEscrow(p)).rejects.toThrow(/#3/)
    expect(svc.invokeContract).toHaveBeenCalledTimes(1)
    expect(isMissingFunction(new Error('Error(Contract, #12)'))).toBe(false)
  })

  it('XLM cards keep working, with their own default limits', async () => {
    const { defaultCardPolicy, CARD_LIMITS, tokenContractOf, x402 } = await setup()
    expect(CARD_LIMITS).toEqual({ USDC: { perPayment: 100, daily: 500 }, XLM: { perPayment: 250, daily: 1000 } })
    const xlm = defaultCardPolicy('XLM')
    expect(xlm).toMatchObject({ token: x402.xlmToken(), maxAmountStroops: 2_500_000_000n, dailyCapStroops: 10_000_000_000n, expiresAt: 0n })
    expect(defaultCardPolicy('USDC')).toMatchObject({ token: tokenContractOf(USDC), maxAmountStroops: 1_000_000_000n, dailyCapStroops: 5_000_000_000n })
  })

  it('an empty card follows its policy’s token; a funded one stays on the escrow’s', async () => {
    const { x402, tokenContractOf } = await setup()
    vi.spyOn(x402, 'getEscrowToken').mockResolvedValue(tokenContractOf(USDC))
    vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue({ asset: x402.xlmToken() } as any)
    const bal = vi.spyOn(x402, 'getEscrowBalance')
    bal.mockResolvedValueOnce(0n)
    expect(await x402.cardToken('f'.repeat(64), 'G')).toBe(x402.xlmToken())
    bal.mockResolvedValueOnce(5n)
    expect(await x402.cardToken('f'.repeat(64), 'G')).toBe(tokenContractOf(USDC))
  })

  it('refuses to switch a funded card to another token', async () => {
    const { sdk, svc, x402, tokenContractOf } = await setup()
    vi.spyOn(x402, 'getEscrowToken').mockResolvedValue(tokenContractOf(USDC))
    vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue({ asset: tokenContractOf(USDC) } as any)
    vi.spyOn(x402, 'getEscrowBalance').mockResolvedValue(10n)
    svc.invokeContractAndWait.mockClear()
    await expect(x402.setAgentPolicy({
      walletSecret: sdk.Keypair.random().secret(), deviceHashHex: 'f'.repeat(64), agentPublicKey: sdk.Keypair.random().publicKey(),
      policy: { maxAmountStroops: 1n, expiresAt: 0n, token: x402.xlmToken() },
    })).rejects.toThrow(/Withdraw the tap balance/)
    expect(svc.invokeContractAndWait).not.toHaveBeenCalled()
  })
})
