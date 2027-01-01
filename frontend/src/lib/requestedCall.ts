/**
 * What the wallet approves must be the call it asked for, and nothing else.
 * Stellar's simulation reply says which authorizations a call needs; this
 * compares them with the arguments our own code built, before any signature.
 * The extension has the same rule (extension/src/shared/requestedCall.ts).
 * The wallet is always the transaction's source, so its signature on the
 * transaction is enough: an entry must use source-account credentials.
 */
import { Address, xdr, type Transaction } from '@stellar/stellar-sdk/axios'
import { Buffer } from 'buffer'

export interface RequestedCall { contractId: string; method: string; args: xdr.ScVal[] }

/** Thrown before signing: nothing was signed or sent. The message is shown as is. */
export class RequestedCallError extends Error {
  constructor() {
    super('Noir stopped this before signing. Nothing was signed or sent. Stellar\'s reply asked your wallet to approve more than you requested. Try again later.')
    this.name = 'RequestedCallError'
  }
}

// Through Buffer: in React Native, toXDR('base64') doesn't return base64.
const sameXdr = (a: { toXDR(): Uint8Array }, b: { toXDR(): Uint8Array }) => Buffer.from(a.toXDR()).equals(Buffer.from(b.toXDR()))

const contractCall = ({ contractId, method, args }: RequestedCall) =>
  new xdr.InvokeContractArgs({ contractAddress: new Address(contractId).toScAddress(), functionName: method, args })

function isCall(node: xdr.SorobanAuthorizedInvocation, call: xdr.InvokeContractArgs): boolean {
  const fn = node.function()
  return fn.switch().name === 'sorobanAuthorizedFunctionTypeContractFn' && sameXdr(fn.contractFn(), call)
}

function matches(tx: Transaction, requested: RequestedCall, signer: string): boolean {
  const op = tx.operations[0]
  if (tx.operations.length !== 1 || op.type !== 'invokeHostFunction' || op.source) return false
  const call = contractCall(requested)
  if (op.func.switch().name !== 'hostFunctionTypeInvokeContract' || !sameXdr(op.func.invokeContract(), call)) return false

  const entries = op.auth ?? []
  if (entries.length === 0) return true
  if (entries.length !== 1) return false
  const root = entries[0].rootInvocation()
  if (entries[0].credentials().switch().name !== 'sorobanCredentialsSourceAccount' || !isCall(root, call)) return false

  const nested = root.subInvocations()
  if (nested.length === 0) return true
  // Only a deposit moves the wallet's money inside the call: transfer(wallet, escrow, amount).
  if (requested.method !== 'fund_escrow' || nested.length !== 1 || nested[0].subInvocations().length !== 0) return false
  const [token, , , amount] = requested.args
  return isCall(nested[0], contractCall({
    contractId: Address.fromScVal(token).toString(),
    method: 'transfer',
    args: [new Address(signer).toScVal(), new Address(requested.contractId).toScVal(), amount],
  }))
}

/** Throws RequestedCallError unless `tx` is exactly `requested` and approves nothing more for `signer`. */
export function assertRequestedCall(tx: Transaction, requested: RequestedCall, signer: string): void {
  let ok = false
  try { ok = matches(tx, requested, signer) } catch { /* unreadable: not what was requested */ }
  if (!ok) throw new RequestedCallError()
}
