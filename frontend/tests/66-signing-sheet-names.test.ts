// The signing sheet names the contract function, with the SDK's bytes as Buffers and as plain Uint8Arrays (as on a phone).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Account, Address, Keypair, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk/axios'
import { summarizeTransaction } from '@/lib/dappBridge'

const me = Keypair.random().publicKey()
const token = StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const call = {
  contractAddress: new Address(token).toScAddress(), functionName: 'transfer',
  args: [new Address(me).toScVal(), new Address(Keypair.random().publicKey()).toScVal(), nativeToScVal(5n, { type: 'i128' })],
}
const txXdr = new TransactionBuilder(new Account(me, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs(call)),
    auth: [new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs(call)), subInvocations: [],
      }),
    })],
  })).setTimeout(300).build().toXDR()

const own = Object.getOwnPropertyDescriptor(Buffer.prototype, 'subarray')!
const slice = Uint8Array.prototype.subarray
const plainBytes = () => {
  delete (Buffer.prototype as any).subarray
  Uint8Array.prototype.subarray = function (this: Uint8Array, a?: number, b?: number) {
    const s = slice.call(this, a, b)
    return new Uint8Array(s.buffer, s.byteOffset, s.byteLength)
  } as any
}
const restore = () => {
  delete (Uint8Array.prototype as any).subarray
  Object.defineProperty(Buffer.prototype, 'subarray', own)
}

describe.each([['Buffers', () => {}, Buffer], ['plain Uint8Arrays', plainBytes, Uint8Array]] as const)('a transfer from the user’s wallet, with bytes as %s', (_name, setUp, kind) => {
  beforeEach(setUp)
  afterEach(restore)

  it('is named in the summary and the full list, with its warning', () => {
    expect(new xdr.InvokeContractArgs(call).toXDR().constructor).toBe(kind)
    const { operations, full } = summarizeTransaction(txXdr, Networks.TESTNET, me)
    expect.soft(operations[0].detail).toMatch(/^transfer on contract C/)
    expect.soft(full.rows.filter((r) => r.label.endsWith('Function')).map((r) => r.value)).toEqual(['transfer', 'transfer'])
    expect.soft(full.warnings).toEqual([expect.stringMatching(/^Authorization 1 runs transfer on C.* from your wallet: check the amount and recipient\.$/)])
  })
})
