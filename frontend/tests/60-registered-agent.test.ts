// "Already registered" counts as done only when the agent on Stellar is the one being registered.
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const secure = vi.hoisted(() => new Map<string, string>())
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: async (k: string) => secure.get(k) ?? null,
  secureSetItem: async (k: string, v: string) => { secure.set(k, v) },
  secureDeleteItem: async (k: string) => { secure.delete(k) },
  isSecretKey: () => false,
}))

import { Account, Keypair, StrKey, xdr } from '@stellar/stellar-sdk'
import { stellarService } from '@/services/stellar-service'
import { x402 } from '@/domain/x402'
import { describeContractError } from '@/domain/contractErrors'
import { AppConfig } from '@/constants/config'

const contractAddress = () => StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const HASH = 'ab'.repeat(32)
const wallet = Keypair.random()
const agent = Keypair.random().publicKey()
const other = Keypair.random().publicKey()
const policy = { maxAmountStroops: 5n, expiresAt: 0n, dailyCapStroops: 9n, token: x402.xlmToken() }
const onChain = (a: string) => ({ agent: a, asset: policy.token, maxAmountStroops: 1n, expiresAt: 0n, dailyCapStroops: 0n, periodSecs: 0 })
const link = () => x402.registerDeviceAndAgentOnChain({ walletSecret: wallet.secret(), deviceHashHex: HASH, agentPublicKey: agent, policy })

let writes: string[]
beforeEach(() => {
  vi.restoreAllMocks()
  secure.clear(); writes = []
  for (const k of ['deviceRegistryContract', 'agentRegistryContract', 'paymentEscrowContract'] as const) {
    vi.spyOn(AppConfig.stellar, k, 'get').mockReturnValue(contractAddress())
  }
  vi.spyOn(stellarService, 'loadSourceAccount').mockResolvedValue(new Account(wallet.publicKey(), '1') as any)
  vi.spyOn(stellarService, 'readContract').mockImplementation(async ({ method }: any) => {
    if (method === 'is_auth') return xdr.ScVal.scvBool(false)
    throw new Error('HostError: Error(Contract, #2)')
  })
  vi.spyOn(stellarService, 'invokeContractAndWait').mockImplementation(async ({ method }: any) => {
    writes.push(method)
    if (method === 'register_agent') throw new Error('Simulation error: HostError: Error(Contract, #3)')
    return 'hash'
  })
})

describe('linking a card whose agent is already registered', () => {
  it('is done when it is this agent', async () => {
    vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue(onChain(agent))
    await expect(link()).resolves.toBeUndefined()
  })

  it.each([['another agent', onChain(other)], ['no agent', null]])('fails, and changes nothing more, when Stellar lists %s', async (_n, p) => {
    vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue(p)
    const e = await link().then(() => null, (err) => err)
    expect(describeContractError('agent_registry', e)).toBe('A payment agent is already authorized for this tag.')
    expect(writes).toEqual(['register_with_profile', 'register_agent'])
  })

  it('does not come back to it by itself when another agent is listed', async () => {
    vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue(onChain(other))
    await link().catch(() => {})
    expect(secure.has(`x402.unfinished.${HASH}`)).toBe(false)
  })

  it('fails when the agent can’t be read', async () => {
    vi.spyOn(x402, 'getAgentPolicy').mockRejectedValue(new Error('Request timed out'))
    const e = await link().then(() => null, (err) => err)
    expect(describeContractError('agent_registry', e)).toMatch(/Could not reach the Stellar network/)
  })

  it('is shown as a failure on the card screen', () => {
    const src = readFileSync(resolve(__dirname, '../src/screens/AgentDetailScreen.tsx'), 'utf8')
    expect(src).not.toContain('Already authorized')
  })
})
