// Every contract call the app signs approves exactly the call it asked for.
// The network is a stub: `reply` builds the authorization entries a simulation returns.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const secure = vi.hoisted(() => new Map<string, string>())
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: async (k: string) => secure.get(k) ?? null,
  secureSetItem: async (k: string, v: string) => { secure.set(k, v) },
  secureDeleteItem: async (k: string) => { secure.delete(k) },
  isSecretKey: () => false,
}))

import * as sdk from '@stellar/stellar-sdk/axios'
import { stellarService } from '@/services/stellar-service'
import { isMissingFunction, tagProfileScVal, tokenContractOf, defaultCardAsset, x402 } from '@/domain/x402'
import { describeContractError } from '@/domain/contractErrors'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { AppConfig } from '@/constants/config'

const { Address, Keypair, xdr } = sdk
type Args = sdk.xdr.InvokeContractArgs
type Invocation = sdk.xdr.SorobanAuthorizedInvocation
type Entry = sdk.xdr.SorobanAuthorizationEntry

const STOPPED = 'Noir stopped this before signing. Nothing was signed or sent. Stellar\'s reply asked your wallet to approve more than you requested. Try again later.'
const contractAddress = () => sdk.StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const [DEVICES, AGENTS, ESCROW, UNKNOWN] = [contractAddress(), contractAddress(), contractAddress(), contractAddress()]
const XLM = tokenContractOf('native')
const USDC = tokenContractOf(defaultCardAsset())
const HASH = 'ab'.repeat(32)
const wallet = Keypair.random()
const me = wallet.publicKey()
const agent = Keypair.random()
const other = Keypair.random().publicKey()

const addr = (a: string) => new Address(a).toScVal()
const i128 = (n: bigint) => sdk.nativeToScVal(n, { type: 'i128' })
const args = (contract: string, fn: string, a: sdk.xdr.ScVal[]) =>
  new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: a })
const node = (call: Args, subs: Invocation[] = []): Invocation => new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call), subInvocations: subs,
})
const transfer = (token: string, to: string, n: bigint, subs: Invocation[] = [], from = me) => node(args(token, 'transfer', [addr(from), addr(to), i128(n)]), subs)
const entry = (credentials: sdk.xdr.SorobanCredentials, rootInvocation: Invocation) => new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation })
const bySource = (root: Invocation) => entry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), root)
const addressCredentials = (who: string) => new xdr.SorobanAddressCredentials({
  address: new Address(who).toScAddress(), nonce: xdr.Int64.fromString('1'), signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid(),
})
const byAddress = (who: string, root: Invocation) => entry(xdr.SorobanCredentials.sorobanCredentialsAddress(addressCredentials(who)), root)
const nameOf = (call: Args) => call.functionName().toString()

/** What the deployed contracts return: the call itself, plus the deposit's own transfer. */
const honest = (call: Args): Entry[] => {
  if (nameOf(call) !== 'fund_escrow') return [bySource(node(call))]
  const [token, from, , amount] = call.args()
  return [bySource(node(call, [node(new xdr.InvokeContractArgs({
    contractAddress: Address.fromScVal(token).toScAddress(), functionName: 'transfer', args: [from, addr(ESCROW), amount],
  }))]))]
}

const svc = stellarService as any
let simulated: string[]
let sent: { method: string; call: Args; tx: any }[]
let sequence: bigint
let signatures: any
let missing: string[]

function network(reply: (call: Args) => Entry[] = honest) {
  simulated = []; sent = []; sequence = 10n; missing = []
  svc.horizon = {
    loadAccount: vi.fn(async (id: string) => new sdk.Account(id, sequence.toString())),
    fetchTimebounds: async () => ({ minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 30 }),
  }
  svc.soroban = {
    simulateTransaction: async (tx: any) => {
      const call: Args = tx.operations[0].func.invokeContract()
      simulated.push(nameOf(call))
      if (missing.includes(nameOf(call))) return { _parsed: true, id: '1', latestLedger: 5000, events: [], error: 'HostError: trying to invoke non-existent contract function' }
      return {
        _parsed: true, id: '1', latestLedger: 5000, events: [], minResourceFee: '1000', transactionData: new sdk.SorobanDataBuilder().setResourceFee(1000),
        // Through bytes, as a server's answer arrives.
        result: { auth: reply(call).map((e) => xdr.SorobanAuthorizationEntry.fromXDR(e.toXDR('base64'), 'base64')), retval: xdr.ScVal.scvVoid() },
      }
    },
    sendTransaction: async (tx: any) => {
      const call: Args = tx.operations[0].func.invokeContract()
      sent.push({ method: nameOf(call), call, tx })
      sequence = BigInt(tx.sequence)
      return { status: 'PENDING', hash: 'hash' }
    },
    getTransaction: async () => ({ status: 'SUCCESS' }),
  }
}
const methods = () => sent.map((s) => s.method)

/** The chain as the card screens read it. */
function card(o: { token?: string; escrow?: bigint; status?: 'mine' | 'free'; policy?: boolean } = {}) {
  const policy = o.policy === false ? null
    : { agent: agent.publicKey(), asset: o.token ?? XLM, maxAmountStroops: 0n, expiresAt: 0n, dailyCapStroops: 0n, periodSecs: 0 }
  vi.spyOn(x402, 'getDeviceOwnership').mockResolvedValue(o.status === 'free' ? { status: 'free' }
    : { status: 'mine', owner: me, agent: agent.publicKey(), createdAt: null, active: true })
  vi.spyOn(x402, 'getAgentPolicy').mockResolvedValue(policy as any)
  vi.spyOn(x402, 'getEscrowBalance').mockResolvedValue(o.escrow ?? 30n)
  vi.spyOn(x402, 'getEscrowToken').mockResolvedValue(o.token ?? XLM)
}
const base = { walletSecret: wallet.secret(), deviceHashHex: HASH }
const policy = { maxAmountStroops: 5n, expiresAt: 0n, dailyCapStroops: 9n }

beforeEach(() => {
  vi.restoreAllMocks()
  secure.clear()
  secure.set('x402.agent.2.secret', agent.secret())
  vi.spyOn(AppConfig.stellar, 'deviceRegistryContract', 'get').mockReturnValue(DEVICES)
  vi.spyOn(AppConfig.stellar, 'agentRegistryContract', 'get').mockReturnValue(AGENTS)
  vi.spyOn(AppConfig.stellar, 'paymentEscrowContract', 'get').mockReturnValue(ESCROW)
  vi.spyOn(stellarService, 'ensureAccountFunded').mockResolvedValue(true)
  vi.spyOn(stellarService, 'getBalanceStrict').mockResolvedValue({
    xlm: 500, subentryCount: 1, tokens: [{ ...(defaultCardAsset() as any), balance: '100' }],
  })
  vi.spyOn(stellarService, 'readContract').mockImplementation(async ({ method }) => {
    if (method === 'get_device') throw new Error('HostError: Error(Contract, #2)')
    return method === 'is_auth' ? xdr.ScVal.scvBool(false) : xdr.ScVal.scvU32(0)
  })
  signatures = vi.spyOn(Keypair.prototype, 'sign')
  network()
})

async function expectStopped(run: Promise<unknown>) {
  const e = await run.then(() => null, (err) => err)
  expect(e?.message).toBe(STOPPED)
  expect(signatures).not.toHaveBeenCalled()
  expect(sent).toEqual([])
  return e
}

describe('calls that match the request', () => {
  it('links a card, on current and older registries', async () => {
    const link = () => x402.registerDeviceAndAgentOnChain({ ...base, agentPublicKey: agent.publicKey(), policy })
    await link()
    expect(methods()).toEqual(['register_with_profile', 'register_agent'])
    network(); missing = ['register_with_profile']
    await link()
    expect(methods()).toEqual(['register', 'register_agent'])
  })

  it('records a tag profile, saves limits and freezes', async () => {
    card()
    expect(await x402.setTagProfileOnChain({ ...base, tagModel: 'NTAG424_DNA', sun: true })).toBe(true)
    await x402.setAgentPolicy({ ...base, agentPublicKey: agent.publicKey(), policy })
    await x402.freezeCard(base)
    expect(methods()).toEqual(['set_profile', 'revoke_agent', 'register_agent', 'revoke_agent'])
  })

  it.each([['XLM', XLM], ['USDC', USDC]])('adds %s to the tap balance', async (_n, token) => {
    card({ token })
    await x402.fundEscrow({ ...base, amountXlm: 2, token })
    expect(methods()).toEqual(['fund_escrow'])
    expect(sent[0].tx.operations[0].auth[0].rootInvocation().subInvocations()).toHaveLength(1)
  })

  it.each([['XLM', XLM], ['USDC', USDC], ['another token', UNKNOWN]])('withdraws, collects and unlinks with %s', async (_n, token) => {
    card({ token })
    await x402.withdrawEscrow({ ...base, amountStroops: 3n, token })
    await x402.claimPayments(wallet.secret(), token)
    expect(await x402.unlinkDevice(base)).toEqual({ agentRevoked: true, sweptStroops: 30n, deviceRevoked: true })
    expect(methods()).toEqual(['defund_escrow', 'claim', 'revoke_agent', 'sweep_on_revoke', 'revoke'])
  })

  it.each([['XLM', XLM], ['USDC', USDC], ['another token', UNKNOWN]])('pays by tap in %s, on current and older escrows', async (_n, token) => {
    const tap = () => x402.authorizeFromEscrow({ agentIndex: 2, deviceHashHex: HASH, merchant: other, amountStroops: 4n, token })
    await tap()
    expect(methods()).toEqual(['pay'])
    network(); missing = ['pay']
    await tap()
    expect(methods()).toEqual(['authorize'])
  })

  it('sends XLM and USDC to a contract account', async () => {
    const to = contractAddress()
    const usdc = defaultCardAsset() as { code: string; issuer: string }
    expect(await stellarService.submitPayment({ sourceSecret: wallet.secret(), destination: to, amount: '1' })).toEqual({ hash: 'hash' })
    expect(await stellarService.submitPayment({ sourceSecret: wallet.secret(), destination: to, amount: '1', assetCode: usdc.code, assetIssuer: usdc.issuer })).toEqual({ hash: 'hash' })
    expect(sent.map((s) => Address.fromScAddress(s.call.contractAddress()).toString())).toEqual([XLM, USDC])
  })

  it('accepts no entries, and a deposit without a nested call', async () => {
    const deposit = { contractId: ESCROW, method: 'fund_escrow', args: [addr(XLM), addr(me), xdr.ScVal.scvBytes(Buffer.from(HASH, 'hex')), i128(7n)], signerSecret: wallet.secret() }
    for (const reply of [() => [], (c: Args) => [bySource(node(c))]]) {
      network(reply)
      await stellarService.invokeContract(deposit)
      expect(methods()).toEqual(['fund_escrow'])
    }
  })

  it('keeps the fee it offered before', async () => {
    await stellarService.invokeContract({ contractId: AGENTS, method: 'revoke_agent', args: [addr(me)], signerSecret: wallet.secret() })
    expect(sent[0].tx.fee).toBe('2100')
  })
})

describe('replies that differ from the request', () => {
  const extra = transfer(USDC, other, 99n)
  const calls: [string, string, string, sdk.xdr.ScVal[]][] = [
    ['register', DEVICES, 'register', [addr(me), addr(other)]],
    ['register_with_profile', DEVICES, 'register_with_profile', [addr(me), addr(other), tagProfileScVal({ model: 4, sun: true })]],
    ['set_profile', DEVICES, 'set_profile', [addr(me), tagProfileScVal({ model: 4, sun: true })]],
    ['revoke', DEVICES, 'revoke', [addr(me)]],
    ['register_agent', AGENTS, 'register_agent', [addr(me), i128(1n)]],
    ['revoke_agent', AGENTS, 'revoke_agent', [addr(me)]],
    ['pay', ESCROW, 'pay', [addr(me), addr(other), i128(1n)]],
    ['authorize', ESCROW, 'authorize', [addr(me), addr(other), i128(1n)]],
    ['claim', ESCROW, 'claim', [addr(XLM), addr(me)]],
    ['defund_escrow', ESCROW, 'defund_escrow', [addr(USDC), i128(1n)]],
    ['sweep_on_revoke', ESCROW, 'sweep_on_revoke', [addr(USDC)]],
    ['transfer', XLM, 'transfer', [addr(me), addr(contractAddress()), i128(1n)]],
    ['fund_escrow', ESCROW, 'fund_escrow', [addr(XLM), addr(me), xdr.ScVal.scvBytes(Buffer.from(HASH, 'hex')), i128(7n)]],
  ]
  const replies: [string, (c: Args) => Entry[]][] = [
    ['a nested transfer', (c) => [bySource(node(c, [extra]))]],
    ['a second entry', (c) => [...honest(c), bySource(extra)]],
    ['a second entry in the wallet’s name', (c) => [...honest(c), byAddress(me, extra)]],
    ['only another call', () => [byAddress(me, extra)]],
    ['credentials that name the wallet', (c) => [byAddress(me, honest(c)[0].rootInvocation())]],
    ['a nested transfer in the wallet’s name', (c) => [byAddress(me, node(c, [extra]))]],
    ['someone else’s credentials', (c) => [byAddress(other, node(c))]],
    ['another function', (c) => [bySource(node(new xdr.InvokeContractArgs({ contractAddress: c.contractAddress(), functionName: 'other', args: c.args() })))]],
    ['another contract', (c) => [bySource(node(new xdr.InvokeContractArgs({ contractAddress: new Address(UNKNOWN).toScAddress(), functionName: c.functionName(), args: c.args() })))]],
    ['other arguments', (c) => [bySource(node(new xdr.InvokeContractArgs({ contractAddress: c.contractAddress(), functionName: c.functionName(), args: [...c.args(), addr(other)] })))]],
  ]
  it.each(calls)('stops %s before signing', async (_n, contractId, method, a) => {
    for (const [, reply] of replies) {
      network(reply)
      await expectStopped(stellarService.invokeContract({ contractId, method, args: a, signerSecret: wallet.secret() }))
    }
  })

  it.each([
    ['V2 address', () => xdr.SorobanCredentials.sorobanCredentialsAddressV2(addressCredentials(me))],
    ['delegate', () => xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
      new xdr.SorobanAddressCredentialsWithDelegates({ addressCredentials: addressCredentials(me), delegates: [] }))],
  ])('stops every call whose entry has %s credentials', async (_n, credentials) => {
    for (const [, contractId, method, a] of calls) {
      network((c) => [entry(credentials(), node(c))])
      await expectStopped(stellarService.invokeContract({ contractId, method, args: a, signerSecret: wallet.secret() }))
    }
  })

  const deposits: [string, Invocation[]][] = [
    ['another amount', [transfer(XLM, ESCROW, 8n)]],
    ['another payee', [transfer(XLM, other, 7n)]],
    ['another payer', [transfer(XLM, ESCROW, 7n, [], other)]],
    ['another token', [transfer(USDC, ESCROW, 7n)]],
    ['a call under the transfer', [transfer(XLM, ESCROW, 7n, [extra])]],
    ['two transfers', [transfer(XLM, ESCROW, 7n), transfer(XLM, ESCROW, 7n)]],
    ['another function', [node(args(XLM, 'approve', [addr(me), addr(ESCROW), i128(7n)]))]],
  ]
  it.each(deposits)('stops a deposit that has %s', async (_n, subs) => {
    network((c) => [bySource(node(c, subs))])
    const [, contractId, method, a] = calls[calls.length - 1]
    await expectStopped(stellarService.invokeContract({ contractId, method, args: a, signerSecret: wallet.secret() }))
  })

  it('stops a withdrawal and a send to a contract account', async () => {
    network((c) => [bySource(node(c, [extra]))])
    await expectStopped(x402.withdrawEscrow({ ...base, amountStroops: 3n, token: USDC }))
    expect(await stellarService.submitPayment({ sourceSecret: wallet.secret(), destination: contractAddress(), amount: '1' })).toEqual({ error: STOPPED })
    expect(sent).toEqual([])
  })

  it('stops a tap without trying another function', async () => {
    network((c) => [bySource(node(c, [extra]))])
    await expectStopped(x402.authorizeFromEscrow({ agentIndex: 2, deviceHashHex: HASH, merchant: other, amountStroops: 4n, token: USDC }))
    expect(simulated).toEqual(['pay'])
  })

  it('says so in the same words on every screen', async () => {
    network((c) => [bySource(node(c, [extra]))])
    const e = await expectStopped(x402.withdrawEscrow({ ...base, amountStroops: 3n, token: USDC }))
    expect(isMissingFunction(e)).toBe(false)
    for (const c of ['device_registry', 'agent_registry', 'payment_escrow'] as const) expect(describeContractError(c, e)).toBe(STOPPED)
    expect(humanizeStellarError(e)).toBe(STOPPED)
  })

  it('needs exactly one operation, the requested call', async () => {
    const { assertRequestedCall } = await import('@/lib/requestedCall')
    const want = { contractId: AGENTS, method: 'revoke_agent', args: [addr(me)] }
    const tx = (ops: any[]) => {
      const b = new sdk.TransactionBuilder(new sdk.Account(me, '1'), { fee: '100', networkPassphrase: sdk.Networks.TESTNET }).setTimeout(30)
      ops.forEach((o) => b.addOperation(o))
      return b.build()
    }
    const call = () => new sdk.Contract(AGENTS).call('revoke_agent', addr(me))
    expect(() => assertRequestedCall(tx([call()]), want, me)).not.toThrow()
    for (const ops of [[call(), call()], [new sdk.Contract(AGENTS).call('revoke_agent', addr(other))], [sdk.Operation.payment({ destination: other, asset: sdk.Asset.native(), amount: '1' })]]) {
      expect(() => assertRequestedCall(tx(ops), want, me)).toThrow(STOPPED)
    }
  })
})

describe('unlink when the reply for one step doesn’t match the request', () => {
  // The same call with another argument.
  const sweepOnly = (c: Args) => (nameOf(c) === 'sweep_on_revoke'
    ? [bySource(node(new xdr.InvokeContractArgs({ contractAddress: c.contractAddress(), functionName: c.functionName(), args: [c.args()[0], xdr.ScVal.scvBytes(Buffer.alloc(32, 1))] })))]
    : honest(c))

  it.each([['XLM', XLM], ['USDC', USDC]])('stops and keeps the card linked for %s', async (_n, token) => {
    card({ token })
    network(sweepOnly)
    await expect(x402.unlinkDevice(base)).rejects.toThrow(STOPPED)
    expect(methods()).toEqual(['revoke_agent'])
  })

  it('skips only that step for any other token', async () => {
    card({ token: UNKNOWN })
    network(sweepOnly)
    expect(await x402.unlinkDevice(base)).toEqual({ agentRevoked: true, sweptStroops: 0n, deviceRevoked: true })
    expect(simulated).toEqual(['revoke_agent', 'sweep_on_revoke', 'revoke'])
    expect(methods()).toEqual(['revoke_agent', 'revoke'])
    // No gap in the account's sequence, or the network would refuse the last step.
    expect(sent.map((s) => s.tx.sequence)).toEqual(['11', '12'])
  })

  it('still stops on any other failure', async () => {
    card({ token: UNKNOWN })
    missing = ['sweep_on_revoke']
    await expect(x402.unlinkDevice(base)).rejects.toThrow(/Simulation error/)
    expect(methods()).toEqual(['revoke_agent'])
  })
})
