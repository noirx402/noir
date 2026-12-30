// The app finishes a link or limits save it started, with exactly those limits,
// and leaves every other missing registration alone. The chain is a small stub
// behind stellarService; everything in domain/x402 is real.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const secure = vi.hoisted(() => new Map<string, string>())
const storage = vi.hoisted(() => ({ keeps: '' }))
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: async (k: string) => secure.get(k) ?? null,
  secureSetItem: async (k: string, v: string) => { secure.set(k, v) },
  secureDeleteItem: async (k: string) => { if (storage.keeps && k.startsWith(storage.keeps)) throw new Error('storage'); secure.delete(k) },
  isSecretKey: () => false,
}))

import { Account, Address, Keypair, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk'
import { stellarService } from '@/services/stellar-service'
import { defaultCardAsset, tokenContractOf, x402 } from '@/domain/x402'
import { AppConfig } from '@/constants/config'

const contractAddress = () => StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const HASH = 'ab'.repeat(32)
const wallet = Keypair.random()
const me = wallet.publicKey()
const agent = Keypair.random().publicKey()
const other = Keypair.random().publicKey()
const XLM = tokenContractOf('native')
const USDC = tokenContractOf(defaultCardAsset())
const base = { walletSecret: wallet.secret(), deviceHashHex: HASH }
const cards = [{ deviceUidHash: HASH, agentPublicKey: agent }]
const limits = (max: bigint, daily: bigint, token?: string) => ({ maxAmountStroops: max, expiresAt: 0n, dailyCapStroops: daily, ...(token ? { token } : {}) })

interface Policy { agent: string; max: bigint; asset: string; expires: bigint; secs: bigint; cap: bigint }
let owner: string | null
let policy: Policy | null
let escrowToken: string | null
let writes: string[]
/** What happens to a write: 'lost' never lands, 'late' lands but isn't confirmed, 'refused' fails. */
let fate: Record<string, 'lost' | 'late' | 'refused' | undefined>
let agents: string

const notFound = () => new Error('HostError: Error(Contract, #2)')
const addr = (a: string) => new Address(a).toScVal()

/** Stellar now lists this, without a save on this phone. */
const nowLists = (p: Policy | null) => { policy = p }
const live = (o: Partial<Policy> = {}): Policy => ({ agent, max: 5n, asset: USDC, expires: 0n, secs: 86_400n, cap: 9n, ...o })
const start = () => x402.syncAgentRegistrations({ walletSecret: wallet.secret(), devices: cards })

beforeEach(() => {
  vi.restoreAllMocks()
  secure.clear(); storage.keeps = ''
  owner = me; policy = null; escrowToken = null; writes = []; fate = {}
  agents = contractAddress()
  const [devices, escrow] = [contractAddress(), contractAddress()]
  vi.spyOn(AppConfig.stellar, 'deviceRegistryContract', 'get').mockReturnValue(devices)
  vi.spyOn(AppConfig.stellar, 'agentRegistryContract', 'get').mockImplementation(() => agents)
  vi.spyOn(AppConfig.stellar, 'paymentEscrowContract', 'get').mockReturnValue(escrow)
  vi.spyOn(stellarService, 'loadSourceAccount').mockImplementation(async () => new Account(me, '1') as any)
  vi.spyOn(stellarService, 'readContract').mockImplementation(async ({ method }: any) => {
    switch (method) {
      case 'get_device':
        if (!owner) throw notFound()
        return nativeToScVal({ agent: addr(agent), created_at: nativeToScVal(1n, { type: 'u64' }), owner: addr(owner), status: nativeToScVal(0, { type: 'u32' }) })
      case 'is_auth': return xdr.ScVal.scvBool(policy?.agent === agent)
      case 'get_policy':
        if (!policy) throw notFound()
        return nativeToScVal({
          agent: addr(policy.agent), asset: addr(policy.asset), expires_at: nativeToScVal(policy.expires, { type: 'u64' }), max_amount: nativeToScVal(policy.max, { type: 'i128' }),
          period_cap: nativeToScVal(policy.cap, { type: 'i128' }), period_secs: nativeToScVal(policy.secs, { type: 'u64' }),
        })
      case 'balance_of': return nativeToScVal(0n, { type: 'i128' })
      case 'escrow_token': return escrowToken ? addr(escrowToken) : xdr.ScVal.scvVoid()
      default: throw new Error(`unexpected read ${method}`)
    }
  })
  vi.spyOn(stellarService, 'invokeContractAndWait').mockImplementation(async ({ method, args }: any) => {
    writes.push(method)
    const f = fate[method]
    if (f === 'refused') throw new Error('Transaction error: txInsufficientBalance')
    if (f === 'lost') throw Object.assign(new Error('Transaction timed out after 60s'), { unconfirmedHash: 'f'.repeat(64) })
    if (method === 'register_with_profile') owner = me
    if (method === 'revoke') owner = null
    if (method === 'revoke_agent') { if (!policy) throw notFound(); policy = null }
    if (method === 'register_agent') {
      if (policy) throw new Error('HostError: Error(Contract, #3)')
      const [, , a, max, asset, expires, secs, cap] = args.map((v: any) => scValToNative(v))
      policy = { agent: a, max, asset, expires, secs, cap }
    }
    if (f === 'late') throw Object.assign(new Error('Transaction timed out after 60s'), { unconfirmedHash: 'f'.repeat(64) })
    return 'a'.repeat(64)
  })
})

describe('a missing registration this phone did not leave behind', () => {
  it('stays off on a restored phone with nothing saved', async () => {
    expect((await start())[0]).toMatchObject({ before: 'missing', outcome: 'skipped' })
    expect(writes).toEqual([])
  })

  it('leaves a finished link alone', async () => {
    owner = null
    await x402.registerDeviceAndAgentOnChain({ ...base, agentPublicKey: agent, policy: limits(5n, 9n, USDC) })
    expect(policy).toMatchObject({ max: 5n, cap: 9n })
    nowLists(null); writes = []
    expect((await start())[0].outcome).toBe('skipped')
    expect(writes).toEqual([])
  })

  it('leaves finished limits alone, also when they changed since', async () => {
    policy = live()
    await x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(250n, 1000n) })
    nowLists(live({ max: 25n, cap: 100n }))
    await start()
    nowLists(null); writes = []
    expect((await start())[0].outcome).toBe('skipped')
    expect(writes).toEqual([])
  })

  it('stays off with limits an earlier version saved', async () => {
    secure.set(`x402.policy.${HASH}`, JSON.stringify({ maxAmountStroops: '250', expiresAt: '0', dailyCapStroops: '1000' }))
    expect((await start())[0].outcome).toBe('skipped')
    expect(writes).toEqual([])
  })
})

describe('a save this phone started', () => {
  it.each(['lost', 'refused'] as const)('finishes a first link by itself when its second step was %s', async (f) => {
    owner = null; fate = { register_agent: f }
    await expect(x402.registerDeviceAndAgentOnChain({ ...base, agentPublicKey: agent, policy: limits(5n, 9n, XLM) })).rejects.toThrow()
    expect(owner).toBe(me); expect(policy).toBeNull()
    fate = {}
    expect((await start())[0]).toMatchObject({ outcome: 'registered' })
    expect(policy).toEqual({ agent, max: 5n, asset: XLM, expires: 0n, secs: 86_400n, cap: 9n })
    nowLists(null)
    expect((await start())[0].outcome).toBe('skipped')
  })

  it('finishes a link whose first step landed after the app stopped waiting', async () => {
    owner = null; fate = { register_with_profile: 'late' }
    await expect(x402.registerDeviceAndAgentOnChain({ ...base, agentPublicKey: agent, policy: limits(5n, 9n, XLM) })).rejects.toThrow()
    fate = {}
    await start()
    expect(policy).toMatchObject({ max: 5n, cap: 9n, asset: XLM })
  })

  it('forgets a link that never started', async () => {
    owner = null; fate = { register_with_profile: 'refused' }
    await expect(x402.registerDeviceAndAgentOnChain({ ...base, agentPublicKey: agent, policy: limits(5n, 9n, XLM) })).rejects.toThrow()
    owner = me; fate = {}
    expect((await start())[0].outcome).toBe('skipped')
  })

  it.each(['lost', 'refused'] as const)('finishes new limits in the card’s own token when saving them was %s', async (f) => {
    policy = live({ asset: XLM }); fate = { register_agent: f }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
    fate = {}
    expect((await start())[0].outcome).toBe('registered')
    expect(policy).toMatchObject({ max: 25n, cap: 100n, asset: XLM })
  })

  it('forgets new limits when turning the old ones off was refused', async () => {
    policy = live(); fate = { revoke_agent: 'refused' }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
    nowLists(null); fate = {}
    expect((await start())[0].outcome).toBe('skipped')
  })

  it('is over when turning on a card that was off is refused', async () => {
    fate = { register_agent: 'refused' }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow('txInsufficientBalance')
    fate = {}; writes = []
    expect((await start())[0].outcome).toBe('skipped')
    expect(writes).toEqual([])
  })

  it.each([['wasn’t confirmed', 'lost'], ['had not finished before', 'refused']] as const)('still finishes by itself when a save on a card that was off %s', async (_n, f) => {
    fate = { register_agent: 'lost' }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
    fate = { register_agent: f }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(30n, 100n) })).rejects.toThrow()
    fate = {}
    expect((await start())[0].outcome).toBe('registered')
    expect(policy).toMatchObject({ max: 30n, cap: 100n })
  })

  it('is over once the card is seen active', async () => {
    fate = { register_agent: 'late' }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
    fate = {}
    expect(await x402.getAgentChainStatus(HASH, agent, me)).toBe('active')
    nowLists(null)
    expect((await start())[0].outcome).toBe('skipped')
  })

  it('counts only for its own agent and agent_registry', async () => {
    fate = { register_agent: 'lost' }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
    fate = {}; writes = []
    const [r] = await x402.syncAgentRegistrations({ walletSecret: wallet.secret(), devices: [{ deviceUidHash: HASH, agentPublicKey: other }] })
    expect(r.outcome).toBe('skipped')
    agents = contractAddress()
    expect((await start())[0].outcome).toBe('skipped')
    expect(writes).toEqual([])
  })

  it('is over when the owner freezes or unlinks', async () => {
    const interrupted = async () => {
      policy = live(); fate = { register_agent: 'lost' }
      await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
      fate = {}
    }
    await interrupted()
    await expect(x402.freezeCard(base)).rejects.toThrow()
    secure.delete(`x402.frozen.${HASH}`)
    expect((await start())[0].outcome).toBe('skipped')
    await interrupted()
    await x402.unlinkDevice(base)
    owner = me
    expect((await start())[0].outcome).toBe('skipped')
  })
})

describe('when the finished record can’t be removed', () => {
  const save = () => x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })
  const link = () => x402.registerDeviceAndAgentOnChain({ ...base, agentPublicKey: agent, policy: limits(25n, 100n, USDC) })
  beforeEach(() => { storage.keeps = 'x402.unfinished.' })

  it('a freeze, a save, an unlink and a link still go through', async () => {
    policy = live()
    await x402.freezeCard(base)
    expect(policy).toBeNull()
    await save()
    expect(policy).toMatchObject({ max: 25n, cap: 100n })
    expect(await x402.unlinkDevice(base)).toMatchObject({ agentRevoked: true, deviceRevoked: true })
    expect(owner).toBeNull()
    await link()
    expect([owner, policy?.agent]).toEqual([me, agent])
  })

  it('new limits are saved also when an old frozen flag can’t be removed', async () => {
    policy = live(); storage.keeps = 'x402.frozen.'
    await save()
    expect(policy).toMatchObject({ max: 25n, cap: 100n })
  })

  it('a refusal keeps its own reason', async () => {
    owner = null; fate = { register_with_profile: 'refused' }
    await expect(link()).rejects.toThrow('txInsufficientBalance')
    owner = me; policy = live(); fate = { revoke_agent: 'refused' }
    await expect(save()).rejects.toThrow('txInsufficientBalance')
    policy = null; fate = { register_agent: 'refused' }
    await expect(save()).rejects.toThrow('txInsufficientBalance')
  })
})

describe('the frozen flag', () => {
  it('stays when a freeze was sent but not confirmed', async () => {
    policy = live(); fate = { revoke_agent: 'late' }
    await expect(x402.freezeCard(base)).rejects.toThrow()
    expect(await x402.isFrozen(HASH)).toBe(true)
    fate = {}
    expect((await start())[0]).toMatchObject({ outcome: 'skipped', reason: 'frozen by its owner' })
  })

  it('goes when a freeze was refused', async () => {
    policy = live(); fate = { revoke_agent: 'refused' }
    await expect(x402.freezeCard(base)).rejects.toThrow()
    expect(await x402.isFrozen(HASH)).toBe(false)
  })

  it('stays when an unfreeze was sent but not confirmed, and goes when it is', async () => {
    policy = live()
    await x402.freezeCard(base)
    fate = { register_agent: 'lost' }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
    expect(await x402.isFrozen(HASH)).toBe(true)
    fate = {}
    expect((await start())[0].outcome).toBe('skipped')
    await x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })
    expect(await x402.isFrozen(HASH)).toBe(false)
  })

  it('does not hold back an interrupted save on a card that was live', async () => {
    policy = live(); fate = { revoke_agent: 'lost' }
    await expect(x402.freezeCard(base)).rejects.toThrow()
    fate = { register_agent: 'lost' }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
    fate = {}
    expect((await start())[0].outcome).toBe('registered')
  })
})

describe('"Authorize on Stellar"', () => {
  const authorize = () => x402.registerDeviceAndAgentOnChain({ ...base, agentPublicKey: agent })

  it('uses the limits, period and token the chain last reported', async () => {
    policy = live()
    await x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(250n, 1000n) })
    nowLists(live({ max: 25n, cap: 100n, secs: 604_800n, asset: XLM }))
    await start()
    nowLists(null)
    await authorize()
    expect(policy).toEqual({ agent, max: 25n, cap: 100n, secs: 604_800n, asset: XLM, expires: 0n })
  })

  it('finishes an unfinished save with its limits', async () => {
    policy = live(); fate = { register_agent: 'refused' }
    await expect(x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(25n, 100n) })).rejects.toThrow()
    fate = {}
    await authorize()
    expect(policy).toMatchObject({ max: 25n, cap: 100n, asset: USDC })
  })

  it('keeps the card’s token when only an earlier version’s limits are saved', async () => {
    secure.set(`x402.policy.${HASH}`, JSON.stringify({ maxAmountStroops: '250', expiresAt: '0', dailyCapStroops: '1000' }))
    escrowToken = XLM
    await authorize()
    expect(policy).toMatchObject({ max: 250n, cap: 1000n, asset: XLM })
  })

  it('does not take limits from a card that is another wallet’s now', async () => {
    policy = live()
    await x402.setAgentPolicy({ ...base, agentPublicKey: agent, policy: limits(5n, 9n) })
    const before = secure.get(`x402.policy.${HASH}`)
    owner = other; policy = live({ max: 0n, cap: 0n, secs: 0n })
    await start()
    expect(secure.get(`x402.policy.${HASH}`)).toBe(before)
  })
})
