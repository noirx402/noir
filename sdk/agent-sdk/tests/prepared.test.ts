// The prepared transaction must match the requested operation.
// The network is a stub: `reply` builds the authorization entries a simulation returns.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Account, Address, Asset, Contract, Keypair, Networks, Operation, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, rpc, xdr, Memo,
  type Transaction,
} from '@stellar/stellar-sdk'
import { NoirAgentClient, TESTNET, checkPrepared, keypairSigner, toCall, type NoirOperation, type NoirSigner } from '../src/index.js'

type Args = xdr.InvokeContractArgs
type Invocation = xdr.SorobanAuthorizedInvocation
type Entry = xdr.SorobanAuthorizationEntry
type Reply = (call: Args) => Entry[]

const MISMATCH = 'The prepared transaction does not match the requested operation. This transaction was not signed or sent.'
const contractAddress = () => StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const XLM = Asset.native().contractId(Networks.TESTNET)
const USDC = new Asset('USDC', Keypair.random().publicKey()).contractId(Networks.TESTNET)
const UNKNOWN = contractAddress()
const TOKENS = [['XLM', XLM], ['USDC', USDC], ['another token', UNKNOWN]] as const
const ESCROW = TESTNET.contracts.paymentEscrow
const HASH = 'ab'.repeat(32)
const wallet = Keypair.random()
const me = wallet.publicKey()
const other = Keypair.random().publicKey()

const addr = (a: string) => new Address(a).toScVal()
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const args = (contract: string, fn: string, a: xdr.ScVal[]): Args =>
  new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: a })
const node = (call: Args, subs: Invocation[] = []): Invocation => new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call), subInvocations: subs,
})
const transfer = (token: string, to: string, n: bigint, subs: Invocation[] = [], from = me) =>
  node(args(token, 'transfer', [addr(from), addr(to), i128(n)]), subs)
const bySource = (rootInvocation: Invocation): Entry =>
  new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation })
const addressCredentials = (who: string) => new xdr.SorobanAddressCredentials({
  address: new Address(who).toScAddress(), nonce: xdr.Int64.fromString('1'), signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid(),
})
const byAddress = (who: string, rootInvocation: Invocation): Entry =>
  new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(addressCredentials(who)), rootInvocation })
const byAddressV2 = (who: string, rootInvocation: Invocation): Entry =>
  new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(addressCredentials(who)), rootInvocation })
const byDelegates = (who: string, rootInvocation: Invocation): Entry => new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
    new xdr.SorobanAddressCredentialsWithDelegates({ addressCredentials: addressCredentials(who), delegates: [] })),
  rootInvocation,
})
const nameOf = (call: Args) => call.functionName().toString()

/** What the deployed contracts return: the call itself, plus the deposit's own transfer. */
const plain: Reply = (call) => {
  if (nameOf(call) !== 'fund_escrow') return [bySource(node(call))]
  const [token, from, , amount] = call.args()
  const escrow = xdr.ScVal.scvAddress(call.contractAddress())
  return [bySource(node(call, [node(new xdr.InvokeContractArgs({ contractAddress: token.address(), functionName: 'transfer', args: [from, escrow, amount] }))]))]
}
/** A call that belongs to a USDC deposit only. */
const extra = transfer(USDC, ESCROW, 5n)

const operations = (token: string): NoirOperation[] => [
  { kind: 'registerDevice', deviceHash: HASH, agent: other },
  { kind: 'registerDeviceWithProfile', deviceHash: HASH, agent: other, profile: { model: 'NTAG424_DNA', sun: true } },
  { kind: 'setTagProfile', deviceHash: HASH, profile: { model: 'NTAG213', sun: false } },
  { kind: 'revokeDevice', deviceHash: HASH },
  { kind: 'authorize', deviceHash: HASH, merchant: other, asset: token, amount: 5n, nonce: 7n },
  { kind: 'pay', deviceHash: HASH, recipient: other, asset: token, amount: 5n, nonce: 7n },
  { kind: 'claim', token },
  { kind: 'registerAgent', deviceHash: HASH, agent: other, asset: token, maxAmount: 5n, expiresAt: new Date('2027-01-01'), periodSecs: 86_400, periodCap: 50n },
  { kind: 'registerAgent', deviceHash: HASH, agent: other, asset: token, maxAmount: 0n },
  { kind: 'revokeAgent', deviceHash: HASH },
  { kind: 'fundEscrow', deviceHash: HASH, token, amount: 5n },
  { kind: 'defundEscrow', deviceHash: HASH, token, amount: 5n },
  { kind: 'sweepOnRevoke', deviceHash: HASH, token },
]
const pay: NoirOperation = { kind: 'pay', deviceHash: HASH, recipient: other, asset: USDC, amount: 5n, nonce: 7n }
const fund: NoirOperation = { kind: 'fundEscrow', deviceHash: HASH, token: USDC, amount: 5n }
const withdraw: NoirOperation = { kind: 'defundEscrow', deviceHash: HASH, token: UNKNOWN, amount: 5n }

function rig(reply: Reply = plain) {
  const client = new NoirAgentClient({ rpcUrl: 'http://127.0.0.1:9' })
  const sent: string[] = []
  const simulated: string[] = []
  vi.spyOn(client.server, 'getAccount').mockImplementation(async (id: string) => new Account(id, '1'))
  vi.spyOn(client.server, 'simulateTransaction').mockImplementation((async (tx: Transaction) => {
    const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()
    simulated.push(nameOf(call))
    return {
      _parsed: true, id: '1', latestLedger: 5000, events: [], minResourceFee: '1000', transactionData: new SorobanDataBuilder(),
      // Through bytes, as a server's answer arrives.
      result: { auth: reply(call).map((e) => xdr.SorobanAuthorizationEntry.fromXDR(e.toXDR('base64'), 'base64')), retval: xdr.ScVal.scvVoid() },
    }
  }) as never)
  vi.spyOn(client.server, 'sendTransaction').mockImplementation((async (tx: Transaction) => {
    sent.push(nameOf((tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()))
    return { status: 'PENDING', hash: 'hash' }
  }) as never)
  vi.spyOn(client.server, 'getTransaction').mockResolvedValue({ status: rpc.Api.GetTransactionStatus.SUCCESS } as never)
  const base = keypairSigner(wallet.secret())
  const signTransaction = vi.fn(base.signTransaction)
  const signer: NoirSigner = { publicKey: me, signTransaction }
  return { client, signer, signTransaction, sent, simulated }
}

async function expectStopped(op: NoirOperation, reply: Reply) {
  const r = rig(reply)
  await expect(r.client.execute(r.signer, op)).rejects.toThrow(MISMATCH)
  expect(r.simulated).toHaveLength(1)
  expect(r.signTransaction).not.toHaveBeenCalled()
  expect(r.sent).toEqual([])
}

describe('matching replies', () => {
  it.each(TOKENS)('runs and prepares every operation with %s', async (_n, token) => {
    for (const op of operations(token)) {
      const { method } = toCall(me, op)
      const r = rig()
      expect(await r.client.execute(r.signer, op)).toEqual({ hash: 'hash' })
      expect(r.sent).toEqual([method])
      expect(r.signTransaction).toHaveBeenCalledTimes(1)
      expect(await r.client.prepare(me, op)).toEqual(expect.any(String))
    }
  })

  it.each(TOKENS)('checkPrepared accepts every prepared operation with %s', async (_n, token) => {
    for (const op of operations(token)) {
      const prepared = await rig().client.prepare(me, op)
      expect(checkPrepared(prepared, { source: me, op, ...TESTNET }).toXDR()).toBe(prepared)
    }
  })

  it('accepts an empty list, and a deposit without a nested call', async () => {
    for (const reply of [() => [], (c: Args) => [bySource(node(c))]]) {
      const r = rig(reply)
      await r.client.execute(r.signer, fund)
      expect(r.sent).toEqual(['fund_escrow'])
    }
  })

  it.each(TOKENS)('unlinks a device that holds %s', async (_n, token) => {
    const r = unlinkRig(plain, token)
    expect(await r.client.unlinkDevice({ owner: r.signer, deviceHash: HASH })).toEqual({ hashes: ['hash', 'hash', 'hash'], escrowReturned: 30n })
    expect(r.sent).toEqual(['revoke_agent', 'sweep_on_revoke', 'revoke'])
  })
})

function unlinkRig(reply: Reply, token: string) {
  const r = rig(reply)
  vi.spyOn(r.client, 'getDeviceOwner').mockResolvedValue(me)
  vi.spyOn(r.client, 'getPolicy').mockResolvedValue({ agent: other, asset: token, maxAmount: 0n, expiresAt: null, periodSecs: 0, periodCap: 0n })
  vi.spyOn(r.client, 'getEscrowBalance').mockResolvedValue(30n)
  vi.spyOn(r.client, 'getEscrowToken').mockResolvedValue(token)
  return r
}

describe('execute stops before the signer when the reply differs', () => {
  const changed = (c: Args, o: { contract?: string; fn?: string; args?: xdr.ScVal[] }) => new xdr.InvokeContractArgs({
    contractAddress: o.contract ? new Address(o.contract).toScAddress() : c.contractAddress(), functionName: o.fn ?? c.functionName(), args: o.args ?? c.args(),
  })
  const replies: [string, Reply][] = [
    ['a nested call', (c) => [bySource(node(c, [extra]))]],
    ['a second entry', (c) => [...plain(c), bySource(extra)]],
    ['a second entry for the same call', (c) => [...plain(c), ...plain(c)]],
    ['a second entry with address credentials', (c) => [...plain(c), byAddress(me, extra)]],
    ['another root call', () => [bySource(extra)]],
    ['address credentials of the signer', (c) => [byAddress(me, node(c))]],
    ['address credentials of another account', (c) => [byAddress(other, node(c))]],
    ['address credentials, version 2', (c) => [byAddressV2(me, node(c))]],
    ['address credentials with delegates', (c) => [byDelegates(me, node(c))]],
    ['another contract', (c) => [bySource(node(changed(c, { contract: UNKNOWN })))]],
    ['another function', (c) => [bySource(node(changed(c, { fn: 'other' })))]],
    ['a changed argument', (c) => [bySource(node(changed(c, { args: [...c.args().slice(0, -1), i128(6n)] })))]],
  ]
  it.each(replies)('%s', async (_n, reply) => {
    for (const op of operations(UNKNOWN)) await expectStopped(op, reply)
  })

  const wrong: [string, Invocation[]][] = [
    ['amount', [transfer(USDC, ESCROW, 6n)]],
    ['payee', [transfer(USDC, other, 5n)]],
    ['token', [transfer(XLM, ESCROW, 5n)]],
    ['payer', [transfer(USDC, ESCROW, 5n, [], other)]],
    ['function', [node(args(USDC, 'approve', [addr(me), addr(ESCROW), i128(5n)]))]],
    ['depth', [transfer(USDC, ESCROW, 5n, [extra])]],
    ['count', [transfer(USDC, ESCROW, 5n), transfer(USDC, ESCROW, 5n)]],
  ]
  it.each(wrong)('a deposit whose nested transfer has another %s', async (_n, subs) => {
    await expectStopped(fund, (c) => [bySource(node(c, subs))])
    await expect(rig((c) => [bySource(node(c, subs))]).client.prepare(me, fund)).rejects.toThrow(MISMATCH)
  })

  it('unlinkDevice runs its steps in order and passes a mismatch on', async () => {
    const r = unlinkRig((c) => (nameOf(c) === 'sweep_on_revoke' ? [byAddress(me, node(c))] : plain(c)), XLM)
    await expect(r.client.unlinkDevice({ owner: r.signer, deviceHash: HASH })).rejects.toThrow(MISMATCH)
    expect(r.simulated).toEqual(['escrow_owner', 'revoke_agent', 'sweep_on_revoke'])
    expect(r.sent).toEqual(['revoke_agent'])
    expect(r.signTransaction).toHaveBeenCalledTimes(1)
  })
})

describe('prepare', () => {
  it('returns only the requested nested calls for the source account', async () => {
    for (const op of operations(UNKNOWN)) {
      await expect(rig((c) => [bySource(node(c, [extra]))]).client.prepare(me, op)).rejects.toThrow(MISMATCH)
      await expect(rig((c) => [byAddress(other, node(c)), bySource(node(c, [extra]))]).client.prepare(me, op)).rejects.toThrow(MISMATCH)
    }
  })

  it('returns only source-account entries for the requested call', async () => {
    for (const op of operations(UNKNOWN)) {
      for (const reply of [() => [bySource(extra)], (c: Args) => [...plain(c), bySource(extra)]]) {
        await expect(rig(reply).client.prepare(me, op)).rejects.toThrow(MISMATCH)
      }
    }
  })

  it.each([
    ['sorobanCredentialsAddress', byAddress], ['sorobanCredentialsAddressV2', byAddressV2], ['sorobanCredentialsAddressWithDelegates', byDelegates],
  ] as const)('builds a withdrawal for a source that is not the owner (%s)', async (name, by) => {
    const xdrOut = await rig((c) => [by(other, node(c))]).client.prepare(me, withdraw)
    const op = (TransactionBuilder.fromXDR(xdrOut, Networks.TESTNET) as Transaction).operations[0] as Operation.InvokeHostFunction
    expect(op.auth).toHaveLength(1)
    expect(op.auth![0].credentials().switch().name).toBe(name)
  })

  it('still names contract errors', async () => {
    const r = rig()
    vi.mocked(r.client.server.simulateTransaction).mockResolvedValue({ _parsed: true, id: '1', latestLedger: 1, events: [], error: 'HostError: Error(Contract, #2)' } as never)
    await expect(r.client.prepare(me, withdraw)).rejects.toMatchObject({ name: 'NoirContractError', errorName: 'InsufficientBalance' })
  })
})

describe('checkPrepared', () => {
  const want = { source: me, op: pay, ...TESTNET }
  const call = (op: NoirOperation = pay, source = me) => {
    const c = toCall(source, op)
    return new Contract(TESTNET.contracts[c.contract]).call(c.method, ...c.args)
  }
  const build = (ops: xdr.Operation[], source = me) => {
    const b = new TransactionBuilder(new Account(source, '1'), { fee: '100', networkPassphrase: Networks.TESTNET }).setTimeout(30)
    ops.forEach((op) => b.addOperation(op))
    return b.build()
  }

  it('returns the transaction for the given network', () => {
    const tx = build([call()])
    expect(checkPrepared(tx.toXDR(), want).hash()).toEqual(tx.hash())
    expect(checkPrepared(tx.toXDR(), { ...want, networkPassphrase: Networks.PUBLIC }).hash()).not.toEqual(tx.hash())
  })

  it('compares the source, the contracts and every field of the operation', () => {
    const tx = build([call()]).toXDR()
    expect(() => checkPrepared(tx, { ...want, source: other })).toThrow(MISMATCH)
    expect(() => checkPrepared(build([call()], other).toXDR(), want)).toThrow(MISMATCH)
    expect(() => checkPrepared(tx, { ...want, contracts: { ...TESTNET.contracts, paymentEscrow: UNKNOWN } })).toThrow(MISMATCH)
    for (const change of [{ amount: 6n }, { recipient: me }, { asset: XLM }, { nonce: 8n }, { deviceHash: 'cd'.repeat(32) }]) {
      expect(() => checkPrepared(tx, { ...want, op: { ...pay, ...change } as NoirOperation })).toThrow(MISMATCH)
    }
  })

  it('needs exactly one contract call without its own source', () => {
    const invoke = (source?: string) => {
      const c = toCall(me, pay)
      return Operation.invokeContractFunction({ contract: ESCROW, function: c.method, args: c.args, source })
    }
    expect(() => checkPrepared(build([invoke()]).toXDR(), want)).not.toThrow()
    const payment = Operation.payment({ destination: other, asset: Asset.native(), amount: '1' })
    for (const ops of [[], [invoke(other)], [invoke(me)], [call(), call()], [payment], [call(), payment]]) {
      expect(() => checkPrepared(build(ops).toXDR(), want)).toThrow(MISMATCH)
    }
  })

  it('needs a readable plain transaction', () => {
    const bump = TransactionBuilder.buildFeeBumpTransaction(other, '200', build([call()]), Networks.TESTNET).toXDR()
    for (const input of ['', 'not xdr', 'AAAA', bump]) expect(() => checkPrepared(input, want)).toThrow(MISMATCH)
  })

  it('applies the authorization rule to a transaction prepared elsewhere', () => {
    const c = toCall(me, pay)
    const own = args(ESCROW, c.method, c.args)
    const withAuth = (auth: Entry[]) => build([Operation.invokeContractFunction({ contract: ESCROW, function: c.method, args: c.args, auth })]).toXDR()
    expect(() => checkPrepared(withAuth([bySource(node(own))]), want)).not.toThrow()
    for (const auth of [[bySource(node(own, [extra]))], [byAddress(me, node(own))], [byAddressV2(me, node(own))], [byDelegates(me, node(own))], [bySource(node(own)), bySource(extra)], [bySource(extra)]]) {
      expect(() => checkPrepared(withAuth(auth), want)).toThrow(MISMATCH)
    }
  })

  describe('expiry, memo and preconditions', () => {
    const NOW = 1_800_000_000
    const at = (maxTime: number, memo: Memo = Memo.none()) => new TransactionBuilder(new Account(me, '1'), {
      fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime }, memo,
    }).addOperation(call()).build().toXDR()
    const setClock = () => vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 })
    afterEach(() => { vi.useRealTimers() })

    it.each([['5 minutes ahead', 300], ['15 minutes ahead', 900], ['already past', -60]])('accepts an expiry %s', (_n, secs) => {
      setClock()
      expect(() => checkPrepared(at(NOW + secs), want)).not.toThrow()
    })

    it('needs an expiry at most 15 minutes ahead', () => {
      setClock()
      const builder = new TransactionBuilder(new Account(me, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      const noBounds = builder.setTimeout(0).addOperation(call()).build()
      const envelope = noBounds.toEnvelope()
      envelope.v1().tx().cond(xdr.Preconditions.precondNone())
      for (const input of [at(NOW + 901), at(0), noBounds.toXDR(), envelope.toXDR('base64')]) {
        expect(() => checkPrepared(input, want)).toThrow(MISMATCH)
      }
    })

    it('needs a transaction without a memo', () => {
      setClock()
      for (const memo of [Memo.text('note'), Memo.text(''), Memo.id('1')]) expect(() => checkPrepared(at(NOW + 300, memo), want)).toThrow(MISMATCH)
    })

    type Preconditions = Partial<NonNullable<ConstructorParameters<typeof TransactionBuilder>[1]>>
    /** The requested call with 5 minutes to run and the given preconditions, from account sequence `seq`. */
    const withPreconditions = (o: Preconditions, seq = '1') => new TransactionBuilder(new Account(me, seq), {
      fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: NOW + 300 }, ...o,
    }).addOperation(call()).build()
    const LAST = '9223372036854775806' // the transaction gets the highest sequence number

    it.each([
      ['a minimum sequence', { minAccountSequence: '1' }],
      ['a minimum sequence of 0', { minAccountSequence: '0' }],
      ['a minimum sequence and the highest sequence number', { minAccountSequence: '1' }, LAST],
      ['a minimum sequence of 0 and the highest sequence number', { minAccountSequence: '0' }, LAST],
      ['a minimum sequence age', { minAccountSequenceAge: 1n }],
      ['a minimum ledger gap', { minAccountSequenceLedgerGap: 1 }],
      ['ledger bounds', { ledgerbounds: { minLedger: 1, maxLedger: 9 } }],
      ['open ledger bounds', { ledgerbounds: { minLedger: 0, maxLedger: 0 } }],
      ['an extra signer', { extraSigners: [other] }],
    ] as [string, Preconditions, string?][])('accepts only time limits, not %s', (_n, o, seq) => {
      setClock()
      expect(() => checkPrepared(withPreconditions(o, seq).toXDR(), want)).toThrow(MISMATCH)
    })

    it('reads preconditions that are left empty as none', () => {
      setClock()
      const envelope = withPreconditions({}).toEnvelope()
      const cond = envelope.v1().tx().cond()
      expect(cond.switch().name).toBe('precondTime')
      envelope.v1().tx().cond(xdr.Preconditions.precondV2(new xdr.PreconditionsV2({
        timeBounds: cond.timeBounds(), ledgerBounds: null, minSeqNum: null, minSeqAge: xdr.Uint64.fromString('0'), minSeqLedgerGap: 0, extraSigners: [],
      })))
      expect(() => checkPrepared(envelope.toXDR('base64'), want)).not.toThrow()
    })
  })

  it('compares a gateway answer with the caller’s own operation and the returned nonce', () => {
    const { nonce: _omitted, ...mine } = pay as Extract<NoirOperation, { kind: 'pay' }>
    /** The gateway's JSON answer: amounts travel as strings. */
    const answer = (change: Partial<typeof mine>) => {
      const op = { ...mine, nonce: 1_800_000_000_000n, ...change }
      return { xdr: build([call(op)]).toXDR(), operation: { ...op, amount: String(op.amount), nonce: String(op.nonce) } }
    }
    const check = (response: ReturnType<typeof answer>) =>
      checkPrepared(response.xdr, { ...want, op: { ...mine, nonce: BigInt(response.operation.nonce) } })
    expect(() => check(answer({}))).not.toThrow()
    for (const change of [{ recipient: me }, { amount: 6n }, { asset: XLM }]) expect(() => check(answer(change))).toThrow(MISMATCH)
  })
})
