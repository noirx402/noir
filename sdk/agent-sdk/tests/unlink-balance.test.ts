import { describe, expect, it, vi } from 'vitest'
import { Address, Asset, Keypair, Networks, scValToNative, xdr, type Operation, type Transaction } from '@stellar/stellar-sdk'
import { NoirAgentClient, TESTNET, keypairSigner, type NoirOperation } from '../src/index.js'

const HASH = 'ab'.repeat(32)
const signer = keypairSigner(Keypair.random().secret())
const me = signer.publicKey
const other = Keypair.random().publicKey()
const XLM = Asset.native().contractId(Networks.TESTNET)
const NONE = xdr.ScVal.scvVoid()
const addr = (a: string) => new Address(a).toScVal()

/** A client whose card holds `escrow`; `recorded` answers escrow_owner. `steps` lists reads of it and operations, in order. */
function rig(o: { escrow?: bigint; recorded?: xdr.ScVal | Error | { error: string }; owner?: string | null; policy?: boolean; fails?: NoirOperation['kind'] }) {
  const client = new NoirAgentClient({ rpcUrl: 'http://127.0.0.1:9' })
  const steps: string[] = []
  vi.spyOn(client, 'getDeviceOwner').mockResolvedValue(o.owner === undefined ? me : o.owner)
  vi.spyOn(client, 'getPolicy').mockResolvedValue(o.policy === false ? null
    : { agent: other, asset: XLM, maxAmount: 0n, expiresAt: null, periodSecs: 0, periodCap: 0n })
  vi.spyOn(client, 'getEscrowBalance').mockResolvedValue(o.escrow ?? 30n)
  vi.spyOn(client, 'getEscrowToken').mockResolvedValue(XLM)
  vi.spyOn(client.server, 'simulateTransaction').mockImplementation((async (tx: Transaction) => {
    const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()
    steps.push(call.functionName().toString())
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(TESTNET.contracts.paymentEscrow)
    expect(Buffer.from(scValToNative(call.args()[0])).toString('hex')).toBe(HASH)
    if (o.recorded instanceof Error) throw o.recorded
    if (o.recorded && !(o.recorded instanceof xdr.ScVal)) return { _parsed: true, id: '1', latestLedger: 1, events: [], error: o.recorded.error }
    return { _parsed: true, id: '1', latestLedger: 1, events: [], result: { auth: [], retval: o.recorded ?? NONE } }
  }) as never)
  vi.spyOn(client, 'execute').mockImplementation(async (_s, op) => {
    steps.push(op.kind)
    if (op.kind === o.fails) throw new Error('stopped')
    return { hash: `hash-${op.kind}` }
  })
  return { steps, unlink: () => client.unlinkDevice({ owner: signer, deviceHash: HASH }) }
}

describe('unlinkDevice and the balance on the card', () => {
  it('leaves a balance recorded for another wallet and finishes the unlink', async () => {
    const r = rig({ recorded: addr(other) })
    expect(await r.unlink()).toEqual({ hashes: ['hash-revokeAgent', 'hash-revokeDevice'], escrowReturned: 0n })
    expect(r.steps).toEqual(['escrow_owner', 'revokeAgent', 'revokeDevice'])
  })

  it('returns the wallet its own balance, in the same order as before', async () => {
    const r = rig({ recorded: addr(me) })
    expect(await r.unlink()).toEqual({ hashes: ['hash-revokeAgent', 'hash-sweepOnRevoke', 'hash-revokeDevice'], escrowReturned: 30n })
    expect(r.steps).toEqual(['escrow_owner', 'revokeAgent', 'sweepOnRevoke', 'revokeDevice'])
  })

  it.each([
    ['the read fails', new Error('socket hang up')],
    ['the contract refuses the read', { error: 'HostError: Error(WasmVm, MissingValue)' }],
    ['no owner is recorded', NONE],
    ['the answer is not an address', xdr.ScVal.scvU32(1)],
  ])('still returns the balance when %s', async (_n, recorded) => {
    const r = rig({ recorded })
    expect(await r.unlink()).toEqual({ hashes: ['hash-revokeAgent', 'hash-sweepOnRevoke', 'hash-revokeDevice'], escrowReturned: 30n })
  })

  it('keeps the device registered when returning the balance fails and the owner is unknown', async () => {
    const r = rig({ recorded: new Error('socket hang up'), fails: 'sweepOnRevoke' })
    await expect(r.unlink()).rejects.toThrow('stopped')
    expect(r.steps.at(-1)).toBe('sweepOnRevoke')
  })

  it('does not look the owner up when there is no balance', async () => {
    const r = rig({ escrow: 0n })
    expect(await r.unlink()).toEqual({ hashes: ['hash-revokeAgent', 'hash-revokeDevice'], escrowReturned: 0n })
    expect(r.steps).toEqual(['revokeAgent', 'revokeDevice'])
  })

  it('keeps its errors for a card of another wallet or one no longer registered', async () => {
    for (const recorded of [addr(me), addr(other)]) {
      await expect(rig({ recorded, owner: other }).unlink()).rejects.toThrow('unlinkDevice: the device belongs to another wallet')
      await expect(rig({ recorded, owner: null }).unlink()).rejects.toThrow('unlinkDevice: escrow remains but the device is no longer registered')
    }
  })
})
