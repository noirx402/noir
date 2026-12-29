// Every contract call the extension signs approves exactly the call it asked for.
// The network is a stub: `reply` builds the authorization entries a simulation returns.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Account, Address, Asset, Contract, Keypair, Networks, Operation, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, xdr,
} from '@stellar/stellar-sdk'
import { Noir } from '../src/shared/noir'
import { USDC_ISSUER, tokenOf } from '../src/shared/tokens'

type Args = xdr.InvokeContractArgs
type Invocation = xdr.SorobanAuthorizedInvocation
type Entry = xdr.SorobanAuthorizationEntry

const STOPPED = 'Noir stopped this before signing. Nothing was signed or sent. Stellar\'s reply asked your wallet to approve more than you requested. Try again later.'
const contractAddress = () => StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const XLM = tokenOf('XLM').contract
const USDC = tokenOf('USDC').contract
const UNKNOWN = contractAddress()
const HASH = 'ab'.repeat(32)
const wallet = Keypair.random()
const me = wallet.publicKey()
const agent = Keypair.random()
const other = Keypair.random().publicKey()

const addr = (a: string) => new Address(a).toScVal()
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const args = (contract: string, fn: string, a: xdr.ScVal[]) =>
  new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: a })
const node = (call: Args, subs: Invocation[] = []): Invocation => new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call), subInvocations: subs,
})
const transfer = (token: string, to: string, n: bigint, subs: Invocation[] = [], from = me) => node(args(token, 'transfer', [addr(from), addr(to), i128(n)]), subs)
const bySource = (rootInvocation: Invocation) => new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation })
const addressCredentials = (who: string) => new xdr.SorobanAddressCredentials({
  address: new Address(who).toScAddress(), nonce: xdr.Int64.fromString('1'), signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid(),
})
const byAddress = (who: string, rootInvocation: Invocation) => new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(addressCredentials(who)), rootInvocation,
})
const nameOf = (call: Args) => call.functionName().toString()

/** What the deployed contracts return: the call itself, plus the deposit's own transfer. */
const honest = (call: Args): Entry[] => {
  if (nameOf(call) !== 'fund_escrow') return [bySource(node(call))]
  const [token, from, , amount] = call.args()
  const escrow = xdr.ScVal.scvAddress(call.contractAddress())
  return [bySource(node(call, [node(new xdr.InvokeContractArgs({ contractAddress: token.address(), functionName: 'transfer', args: [from, escrow, amount] }))]))]
}

function rig(reply: (call: Args) => Entry[] = honest, o: { token?: string; policy?: boolean; linked?: boolean } = {}) {
  const n = new Noir('TESTNET')
  const c = n.client
  const token = o.token ?? USDC
  const simulated: string[] = []
  const sent: string[] = []
  let policy = o.policy !== false
  let pending = 5n
  vi.spyOn(c.server, 'getAccount').mockImplementation(async (id: string) => new Account(id, '1'))
  vi.spyOn(c.server, 'simulateTransaction').mockImplementation((async (tx: any) => {
    const call: Args = tx.operations[0].func.invokeContract()
    simulated.push(nameOf(call))
    return {
      _parsed: true, id: '1', latestLedger: 5000, events: [], minResourceFee: '1000', transactionData: new SorobanDataBuilder().setResourceFee(1000),
      // Through bytes, as a server's answer arrives.
      result: { auth: reply(call).map((e) => xdr.SorobanAuthorizationEntry.fromXDR(e.toXDR('base64'), 'base64')), retval: xdr.ScVal.scvVoid() },
    }
  }) as any)
  vi.spyOn(c.server, 'sendTransaction').mockImplementation((async (tx: any) => {
    const name = nameOf(tx.operations[0].func.invokeContract())
    sent.push(name)
    if (name === 'claim') pending = 0n
    if (name === 'revoke_agent') policy = false
    return { status: 'PENDING', hash: 'hash' }
  }) as any)
  vi.spyOn(c.server, 'getTransaction').mockResolvedValue({ status: 'SUCCESS' } as any)
  vi.spyOn(c, 'getDevice').mockImplementation(async () => (o.linked === false ? null : { owner: me, agent: agent.publicKey(), active: true, createdAt: null }) as any)
  vi.spyOn(c, 'getPolicy').mockImplementation(async () => (policy
    ? { agent: agent.publicKey(), asset: token, maxAmount: 0n, expiresAt: null, periodSecs: 0, periodCap: 0n } : null) as any)
  vi.spyOn(c, 'getEscrowBalance').mockResolvedValue(30_000_000n)
  vi.spyOn(c, 'getEscrowToken').mockResolvedValue(token)
  vi.spyOn(c, 'getPendingBalance').mockImplementation(async () => pending)
  vi.spyOn(c, 'checkPayment').mockResolvedValue({ ok: true } as any)
  vi.spyOn(n, 'escrowOwner').mockResolvedValue(me)
  vi.spyOn(n, 'tapFee').mockResolvedValue(0.1)
  vi.spyOn(n, 'allocateAgent').mockResolvedValue({ index: 2, kp: agent })
  vi.spyOn(n, 'account').mockResolvedValue({ exists: true, xlm: 100, subentries: 1, tokens: [{ code: 'USDC', issuer: USDC_ISSUER, amount: 50 }] })
  return { n, sent, simulated }
}

let signatures: any
beforeEach(() => {
  vi.restoreAllMocks()
  signatures = vi.spyOn(Keypair.prototype, 'sign')
})

describe('calls that match the request', () => {
  it('links a card, saves its limits and freezes it', async () => {
    const free = rig(honest, { linked: false })
    await free.n.link({ wallet, seed: new Uint8Array(64), deviceHash: HASH })
    expect(free.sent).toEqual(['register', 'register_agent'])
    const mine = rig()
    await mine.n.setPolicy(wallet, HASH, 5, 0, 10)
    expect(mine.sent).toEqual(['revoke_agent', 'register_agent'])
    const live = rig()
    await live.n.freeze(wallet, HASH)
    expect(live.sent).toEqual(['revoke_agent'])
  })

  it.each([['XLM', XLM], ['USDC', USDC]] as const)('adds, withdraws, pays, charges and claims in %s', async (unit, token) => {
    const r = rig(honest, { token })
    await r.n.fundEscrow(wallet, HASH, 2, token)
    await r.n.withdrawEscrow(wallet, HASH, 2, token)
    await r.n.authorize(agent, HASH, other, 1, unit)
    await r.n.charge(wallet, agent, HASH, 1, unit)
    await r.n.claim(wallet, unit)
    expect(r.sent).toEqual(['fund_escrow', 'defund_escrow', 'authorize', 'pay', 'claim'])
  })

  it.each([['XLM', XLM], ['USDC', USDC], ['another token', UNKNOWN]])('withdraws and unlinks a card that holds %s', async (_n, token) => {
    const r = rig(honest, { token })
    await r.n.withdrawEscrow(wallet, HASH, 1, token)
    expect(await r.n.unlink(wallet, HASH, null)).toMatchObject({ escrowReturned: 3 })
    expect(r.sent).toEqual(['defund_escrow', 'revoke_agent', 'sweep_on_revoke', 'revoke'])
  })

  it('sends XLM to a contract account and quotes the same fee', async () => {
    const r = rig()
    const to = contractAddress()
    expect(await r.n.contractFeeXlm(me, to, 1)).toBe(0.00011)
    expect(await r.n.pay(wallet, to, 1)).toBe('hash')
    expect(r.sent).toEqual(['transfer'])
  })

  it('accepts no entries, and a deposit without a nested call', async () => {
    for (const reply of [() => [], (c: Args) => [bySource(node(c))]]) {
      const r = rig(reply)
      await r.n.fundEscrow(wallet, HASH, 2, USDC)
      expect(r.sent).toEqual(['fund_escrow'])
    }
  })
})

describe('replies that differ from the request', () => {
  const extra = transfer(USDC, other, 99n)
  const run: [string, (n: Noir) => Promise<unknown>, { token?: string; policy?: boolean; linked?: boolean }?][] = [
    ['register', (n) => n.link({ wallet, seed: new Uint8Array(64), deviceHash: HASH }), { linked: false }],
    ['register_agent', (n) => n.setPolicy(wallet, HASH, 5, 0, 10), { policy: false }],
    ['revoke_agent', (n) => n.freeze(wallet, HASH)],
    ['fund_escrow', (n) => n.fundEscrow(wallet, HASH, 2, USDC)],
    ['defund_escrow', (n) => n.withdrawEscrow(wallet, HASH, 2, USDC)],
    ['authorize', (n) => n.authorize(agent, HASH, other, 1, 'USDC')],
    ['pay', (n) => n.charge(wallet, agent, HASH, 1, 'USDC')],
    ['claim', (n) => n.claim(wallet, 'USDC')],
    ['transfer', (n) => n.pay(wallet, contractAddress(), 1)],
    ['sweep_on_revoke', (n) => n.invoke(wallet, 'paymentEscrow', 'sweep_on_revoke', [addr(USDC)])],
    ['revoke', (n) => n.invoke(wallet, 'deviceRegistry', 'revoke', [addr(me)])],
  ]
  const replies: ((c: Args) => Entry[])[] = [
    (c) => [bySource(node(c, [extra]))],
    (c) => [...honest(c), bySource(extra)],
    (c) => [...honest(c), byAddress(me, extra)],
    () => [bySource(extra)],
    // The extension signs only the transaction, so credentials that name an address never fit.
    (c) => [byAddress(me, node(c))],
    (c) => [byAddress(other, node(c))],
    (c) => [bySource(node(new xdr.InvokeContractArgs({ contractAddress: c.contractAddress(), functionName: 'other', args: c.args() })))],
    (c) => [bySource(node(new xdr.InvokeContractArgs({ contractAddress: new Address(UNKNOWN).toScAddress(), functionName: c.functionName(), args: c.args() })))],
    (c) => [bySource(node(new xdr.InvokeContractArgs({ contractAddress: c.contractAddress(), functionName: c.functionName(), args: [...c.args(), addr(other)] })))],
  ]
  it.each(run)('stops %s before signing', async (name, call, o) => {
    for (const reply of replies) {
      const r = rig(reply, o)
      await expect(call(r.n)).rejects.toThrow(STOPPED)
      expect(r.simulated).toEqual([name])
      expect(r.sent).toEqual([])
      expect(signatures).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['V2 address', () => xdr.SorobanCredentials.sorobanCredentialsAddressV2(addressCredentials(me))],
    ['delegate', () => xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
      new xdr.SorobanAddressCredentialsWithDelegates({ addressCredentials: addressCredentials(me), delegates: [] }))],
  ])('stops every call whose entry has %s credentials', async (_n, credentials) => {
    for (const [, call, o] of run) {
      const r = rig((c) => [new xdr.SorobanAuthorizationEntry({ credentials: credentials(), rootInvocation: node(c) })], o)
      await expect(call(r.n)).rejects.toThrow(STOPPED)
      expect(r.sent).toEqual([])
    }
    expect(signatures).not.toHaveBeenCalled()
  })

  it('stops a deposit whose nested transfer isn’t the requested one', async () => {
    const escrow = new Noir('TESTNET').client.contracts.paymentEscrow
    const n = 20_000_000n
    const wrong: Invocation[][] = [
      [transfer(USDC, escrow, n + 1n)], [transfer(USDC, other, n)], [transfer(XLM, escrow, n)], [transfer(USDC, escrow, n, [], other)],
      [transfer(USDC, escrow, n, [extra])], [transfer(USDC, escrow, n), transfer(USDC, escrow, n)], [node(args(USDC, 'approve', [addr(me), addr(escrow), i128(n)]))],
    ]
    for (const subs of wrong) {
      const r = rig((c) => [bySource(node(c, subs))])
      await expect(r.n.fundEscrow(wallet, HASH, 2, USDC)).rejects.toThrow(STOPPED)
      expect(r.sent).toEqual([])
    }
    expect(signatures).not.toHaveBeenCalled()
  })

  it('needs exactly one operation, the requested call', async () => {
    const { assertRequestedCall } = await import('../src/shared/requestedCall')
    const want = { contractId: UNKNOWN, method: 'revoke', args: [addr(me)] }
    const tx = (ops: xdr.Operation[]) => {
      const b = new TransactionBuilder(new Account(me, '1'), { fee: '100', networkPassphrase: Networks.TESTNET }).setTimeout(30)
      ops.forEach((op) => b.addOperation(op))
      return b.build()
    }
    const call = () => new Contract(UNKNOWN).call('revoke', addr(me))
    expect(() => assertRequestedCall(tx([call()]), want, me)).not.toThrow()
    for (const ops of [[call(), call()], [new Contract(UNKNOWN).call('revoke', addr(other))], [Operation.payment({ destination: other, asset: Asset.native(), amount: '1' })]]) {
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
    const r = rig(sweepOnly, { token })
    await expect(r.n.unlink(wallet, HASH, null)).rejects.toThrow(STOPPED)
    expect(r.sent).toEqual(['revoke_agent'])
  })

  it('skips only that step for any other token', async () => {
    const r = rig(sweepOnly, { token: UNKNOWN })
    expect(await r.n.unlink(wallet, HASH, null)).toMatchObject({ escrowReturned: 0, agentSwept: 0 })
    expect(r.simulated).toEqual(['revoke_agent', 'sweep_on_revoke', 'revoke'])
    expect(r.sent).toEqual(['revoke_agent', 'revoke'])
  })

  it('still stops on any other failure', async () => {
    const r = rig(honest, { token: UNKNOWN })
    const simulate = vi.mocked(r.n.client.server.simulateTransaction).getMockImplementation()!
    vi.mocked(r.n.client.server.simulateTransaction).mockImplementation((async (tx: any) => {
      if (nameOf(tx.operations[0].func.invokeContract()) === 'sweep_on_revoke') throw new Error('offline')
      return simulate(tx)
    }) as any)
    await expect(r.n.unlink(wallet, HASH, null)).rejects.toThrow(/Unlinking stopped while returning its .*offline/)
    expect(r.sent).toEqual(['revoke_agent'])
  })
})
