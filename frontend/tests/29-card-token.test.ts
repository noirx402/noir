import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/secureStorage', () => ({
  secureGetItem: vi.fn(async () => null), secureSetItem: vi.fn(async () => {}), secureDeleteItem: vi.fn(async () => {}),
}))
vi.mock('@/services/stellar-service', () => ({
  stellarService: {
    networkName: 'testnet',
    getBalance: vi.fn(),
    invokeContractAndWait: vi.fn().mockResolvedValue('hash'),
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

    svc.getBalance.mockResolvedValue({ xlm: 1000, subentryCount: 0, tokens: [] })
    await expect(x402.fundEscrow({ walletSecret: secret, deviceHashHex: 'f'.repeat(64), amountXlm: 5 })).rejects.toThrow(/Add USDC/)

    svc.getBalance.mockResolvedValue({ xlm: 1000, subentryCount: 1, tokens: [{ ...USDC, balance: '3.0000000', limit: '1000' }] })
    await expect(x402.fundEscrow({ walletSecret: secret, deviceHashHex: 'f'.repeat(64), amountXlm: 5 })).rejects.toThrow(/You have 3 USDC/)
    expect(svc.invokeContractAndWait).not.toHaveBeenCalled()

    svc.getBalance.mockResolvedValue({ xlm: 1000, subentryCount: 1, tokens: [{ ...USDC, balance: '30.0000000', limit: '1000' }] })
    await x402.fundEscrow({ walletSecret: secret, deviceHashHex: 'f'.repeat(64), amountXlm: 5 })
    const call = svc.invokeContractAndWait.mock.calls[0][0]
    expect(call.method).toBe('fund_escrow')
    expect(sdk.scValToNative(call.args[0])).toBe(tokenContractOf(USDC))
    expect(sdk.scValToNative(call.args[3])).toBe(50_000_000n)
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
})
