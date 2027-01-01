// Unlinking a card whose tap balance belongs to another wallet leaves that
// balance alone and finishes, as the extension does.
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/secureStorage', () => ({
  secureGetItem: async () => null, secureSetItem: async () => {}, secureDeleteItem: async () => {}, isSecretKey: () => false,
}))

import { Account, Address, Keypair, nativeToScVal, StrKey, xdr } from '@stellar/stellar-sdk'
import { stellarService } from '@/services/stellar-service'
import { x402 } from '@/domain/x402'
import { AppConfig } from '@/constants/config'

const contractAddress = () => StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const HASH = 'ab'.repeat(32)
const wallet = Keypair.random()
const me = wallet.publicKey()
const other = Keypair.random().publicKey()
const agent = Keypair.random().publicKey()
const addr = (a: string) => new Address(a).toScVal()
const unlink = () => x402.unlinkDevice({ walletSecret: wallet.secret(), deviceHashHex: HASH })

let escrowOwner: () => xdr.ScVal
let linked: boolean
let writes: string[]

beforeEach(() => {
  vi.restoreAllMocks()
  linked = true; writes = []
  for (const k of ['deviceRegistryContract', 'agentRegistryContract', 'paymentEscrowContract'] as const) {
    vi.spyOn(AppConfig.stellar, k, 'get').mockReturnValue(contractAddress())
  }
  vi.spyOn(stellarService, 'loadSourceAccount').mockResolvedValue(new Account(me, '1') as any)
  vi.spyOn(x402, 'getDeviceOwnership').mockImplementation(async () => (linked
    ? { status: 'mine', owner: me, agent, createdAt: 1, active: true } : { status: 'free' }))
  vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue({ agent, asset: x402.xlmToken(), maxAmountStroops: 0n, expiresAt: 0n, dailyCapStroops: 0n, periodSecs: 0 })
  vi.spyOn(x402, 'getEscrowBalance').mockResolvedValue(1n)
  vi.spyOn(x402, 'getEscrowToken').mockResolvedValue(x402.xlmToken())
  vi.spyOn(stellarService, 'readContract').mockImplementation(async ({ method }: any) => {
    if (method === 'escrow_owner') return escrowOwner()
    throw new Error(`unexpected read ${method}`)
  })
  vi.spyOn(stellarService, 'invokeContractAndWait').mockImplementation(async ({ method }: any) => {
    writes.push(method)
    // The contract returns a balance only to the wallet that owns it.
    if (method === 'sweep_on_revoke' && escrowOwner().switch().name === 'scvAddress' && Address.fromScVal(escrowOwner()).toString() !== me) {
      throw new Error('HostError: Error(Contract, #6)')
    }
    return 'hash'
  })
})

describe('unlinking a card that holds money', () => {
  it('leaves another wallet’s balance alone and finishes', async () => {
    escrowOwner = () => addr(other)
    expect(await unlink()).toEqual({ agentRevoked: true, sweptStroops: 0n, deviceRevoked: true })
    expect(writes).toEqual(['revoke_agent', 'revoke'])
  })

  it('returns this wallet’s own balance first', async () => {
    escrowOwner = () => addr(me)
    expect(await unlink()).toEqual({ agentRevoked: true, sweptStroops: 1n, deviceRevoked: true })
    expect(writes).toEqual(['revoke_agent', 'sweep_on_revoke', 'revoke'])
  })

  it.each([
    ['the read fails', () => { throw new Error('timeout') }],
    ['nobody is recorded', () => xdr.ScVal.scvVoid()],
    ['the answer isn’t an address', () => nativeToScVal(0, { type: 'u32' })],
  ])('still returns the balance before anything else when %s', async (_n, read) => {
    let sweeps = true
    escrowOwner = read
    vi.mocked(stellarService.invokeContractAndWait).mockImplementation(async ({ method }: any) => {
      writes.push(method)
      if (method === 'sweep_on_revoke' && !sweeps) throw new Error('Transaction timed out after 60s')
      return 'hash'
    })
    expect(await unlink()).toMatchObject({ sweptStroops: 1n, deviceRevoked: true })
    sweeps = false; writes = []
    await expect(unlink()).rejects.toThrow()
    expect(writes).toEqual(['revoke_agent', 'sweep_on_revoke'])
  })

  it('still says so when the card isn’t linked here', async () => {
    linked = false
    escrowOwner = () => addr(other)
    await expect(unlink()).rejects.toThrow('belongs to another wallet')
    expect(writes).not.toContain('revoke')
  })
})
