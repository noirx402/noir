import { Address, TransactionBuilder, xdr, type Transaction } from '@stellar/stellar-sdk'
import { toHex } from './bytes.js'

/** One contract call: the contract's address, the function and its arguments. */
export interface ContractCall { contractId: string; method: string; args: xdr.ScVal[] }

/** The prepared transaction is not the requested operation. It was not signed or sent. */
export class PreparedMismatchError extends Error {
  constructor() {
    super('The prepared transaction does not match the requested operation. This transaction was not signed or sent.')
    this.name = 'PreparedMismatchError'
  }
}

/** Runs `test`; false or unreadable input is a mismatch. */
function must(test: () => boolean): void {
  let ok = false
  try { ok = test() } catch { /* unreadable: not what was requested */ }
  if (!ok) throw new PreparedMismatchError()
}

// Compared as bytes: in React Native, toXDR('base64') doesn't return base64.
const sameCall = (a: xdr.InvokeContractArgs, b: xdr.InvokeContractArgs) => toHex(a.toXDR()) === toHex(b.toXDR())

const contractCall = ({ contractId, method, args }: ContractCall) =>
  new xdr.InvokeContractArgs({ contractAddress: new Address(contractId).toScAddress(), functionName: method, args })

function isCall(node: xdr.SorobanAuthorizedInvocation, call: xdr.InvokeContractArgs): boolean {
  const fn = node.function()
  return fn.switch().name === 'sorobanAuthorizedFunctionTypeContractFn' && sameCall(fn.contractFn(), call)
}

const bySource = (entry: xdr.SorobanAuthorizationEntry) => entry.credentials().switch().name === 'sorobanCredentialsSourceAccount'

/** Nested calls belong to a deposit only: its own transfer(source, escrow, amount). */
function nestedCallsMatch(entry: xdr.SorobanAuthorizationEntry, requested: ContractCall, source: string): boolean {
  const nested = entry.rootInvocation().subInvocations()
  if (nested.length === 0) return true
  if (requested.method !== 'fund_escrow' || nested.length !== 1 || nested[0].subInvocations().length !== 0) return false
  const [token, , , amount] = requested.args
  return isCall(nested[0], contractCall({
    contractId: Address.fromScVal(token).toString(),
    method: 'transfer',
    args: [new Address(source).toScVal(), new Address(requested.contractId).toScVal(), amount],
  }))
}

function authOf(tx: Transaction): xdr.SorobanAuthorizationEntry[] {
  const op = tx.operations[0]
  return (op.type === 'invokeHostFunction' && op.auth) || []
}

/** What an entry authorizes is `requested`, with the nested calls that belong to it. */
const entryMatches = (entry: xdr.SorobanAuthorizationEntry, requested: ContractCall, source: string) =>
  isCall(entry.rootInvocation(), contractCall(requested)) && nestedCallsMatch(entry, requested, source)

/** Throws unless every source-account entry is for `requested`. Entries with address credentials are left as they are. */
export function assertSourceEntries(tx: Transaction, requested: ContractCall, source: string): void {
  must(() => authOf(tx).every((entry) => !bySource(entry) || entryMatches(entry, requested, source)))
}

/** Throws unless `tx` is exactly `requested`, sent and authorized by `source`. */
export function assertPrepared(tx: Transaction, requested: ContractCall, source: string): void {
  must(() => {
    const op = tx.operations[0]
    if (tx.source !== source || tx.operations.length !== 1 || op.type !== 'invokeHostFunction' || op.source) return false
    if (op.func.switch().name !== 'hostFunctionTypeInvokeContract' || !sameCall(op.func.invokeContract(), contractCall(requested))) return false
    const entries = authOf(tx)
    return entries.length <= 1 && entries.every((entry) => bySource(entry) && entryMatches(entry, requested, source))
  })
}

/** The SDK sets 5 minutes; the rest allows for a clock that is behind. */
const MAX_EXPIRY_SEC = 15 * 60

/** An expiry at most 15 minutes ahead. One that looks past is fine: the network decides that. */
function expiresSoon(tx: Transaction): boolean {
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0) // 0 = no expiry
  return maxTime > 0 && maxTime <= Date.now() / 1000 + MAX_EXPIRY_SEC
}

/** Time limits are the only precondition the SDK sets. An age, gap or signer list left empty reads as 0 or []. */
const onlyTimeLimits = (tx: Transaction) =>
  tx.ledgerBounds === undefined && tx.minAccountSequence === undefined
  && !tx.minAccountSequenceAge && !tx.minAccountSequenceLedgerGap && !tx.extraSigners?.length

/** Reads a plain (not fee-bump) transaction with an expiry, no other precondition and no memo; anything else is a mismatch. */
export function readPrepared(preparedXdr: string, networkPassphrase: string): Transaction {
  let tx: ReturnType<typeof TransactionBuilder.fromXDR> | undefined
  must(() => {
    tx = TransactionBuilder.fromXDR(preparedXdr, networkPassphrase)
    return !('innerTransaction' in tx) && tx.memo.type === 'none' && expiresSoon(tx) && onlyTimeLimits(tx)
  })
  return tx as Transaction
}
