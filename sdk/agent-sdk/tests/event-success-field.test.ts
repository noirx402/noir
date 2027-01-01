import { describe, expect, it } from 'vitest'
import { Contract, Keypair, nativeToScVal, xdr, type rpc } from '@stellar/stellar-sdk'
import { decodeEvent, TESTNET } from '../src/index.js'

const C = TESTNET.contracts
const HASH = 'ab'.repeat(32)
const shop = Keypair.random().publicKey()

/** A `pay` event as the RPC server sends it; `flag` is what only servers before v30 add. */
function paid(flag: { inSuccessfulContractCall?: boolean }, contractId = C.paymentEscrow) {
  return {
    id: '0001-1', type: 'contract', ledger: 100, ledgerClosedAt: '2026-12-30T00:00:00Z',
    transactionIndex: 0, operationIndex: 0, txHash: 'f'.repeat(64), contractId: new Contract(contractId),
    topic: [xdr.ScVal.scvSymbol('pay'), xdr.ScVal.scvBytes(Buffer.from(HASH, 'hex')), nativeToScVal(shop, { type: 'address' })],
    value: nativeToScVal({ amount: 5n, token: C.deviceRegistry }, { type: { amount: ['symbol', 'i128'], token: ['symbol', 'address'] } }),
    ...flag,
  } as unknown as rpc.Api.EventResponse
}

describe('events with and without inSuccessfulContractCall', () => {
  it('reads an event from a server that no longer sends the field (RPC v30)', () => {
    expect(decodeEvent(paid({}), C)).toMatchObject({ type: 'payment.paid', deviceHash: HASH, recipient: shop, amount: 5n, token: C.deviceRegistry })
  })

  it('still reads true and refuses false from an older server', () => {
    expect(decodeEvent(paid({ inSuccessfulContractCall: true }), C)?.type).toBe('payment.paid')
    expect(decodeEvent(paid({ inSuccessfulContractCall: false }), C)).toBeNull()
  })

  it('still ignores another contract that sends the same event', () => {
    expect(decodeEvent(paid({}, 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'), C)).toBeNull()
  })
})
