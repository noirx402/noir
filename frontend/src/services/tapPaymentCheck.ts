/**
 * Merchant side of a relayed tap payment: is this transaction really the
 * payment we asked for?
 *
 * The relay only passes on a transaction hash from the payer's phone, and the
 * payer could send the hash of any old successful transaction. So before the
 * POS shows "payment received" it fetches the transaction and checks that it
 * called payment_escrow.pay (or authorize) for this card, paying this
 * merchant, in the requested token, for exactly the requested amount, and
 * that it landed after the request was made. Anything else counts as not paid.
 * Accepted payments are kept in a list on this phone, each with its sale.
 *
 * The checks are pure functions over the decoded transaction, so they're
 * tested without a network.
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Buffer } from 'buffer'
import { Address, FeeBumpTransaction, scValToNative, TransactionBuilder, xdr } from '@stellar/stellar-sdk'
import { Config } from '@/constants/config'

/** What the merchant asked for. */
export interface ExpectedTapPayment {
  /** payment_escrow contract id (C…). */
  escrowContract: string
  /** This merchant's account (G…): `recipient` of pay, `merchant` of authorize. */
  recipient: string
  /** Token contract (C…). */
  asset: string
  /** Smallest units (stroops). */
  amount: bigint
  /** sha256(card UID), 64 hex chars. */
  deviceHash: string
  /** Unix seconds the request was made. A transaction from before it is an old one being reused. */
  requestedAt?: number
  /** The request's nonce: names the sale, so checking it again passes. Without it the payment isn't remembered. */
  nonce?: string
}

/** One contract call in a transaction. */
export interface ContractInvocation {
  contractId: string
  fn: string
  args: xdr.ScVal[]
}

export type TapCheck =
  | { ok: true; fn: 'pay' | 'authorize' }
  | { ok: false; reason: TapRefusal }

export type TapRefusal =
  | 'not_found' | 'failed' | 'not_one_call' | 'wrong_contract' | 'wrong_function' | 'malformed'
  | 'wrong_device' | 'wrong_recipient' | 'wrong_asset' | 'wrong_amount' | 'too_old'

/** Ledger close time may run a little behind the merchant phone's clock. */
const CLOCK_SLACK_SEC = 60
/** payment_escrow.pay / authorize(agent, device_hash, recipient|merchant, asset, amount, nonce). */
const PAYMENT_FNS = new Set(['pay', 'authorize'])

/** The contract calls in a transaction envelope (fee-bumped or not). Base64 or decoded. */
export function contractInvocations(envelope: xdr.TransactionEnvelope | string): ContractInvocation[] {
  // Re-decode with this module's xdr: the RPC client may come from another copy of the SDK.
  // Bytes go through Buffer: in React Native, their own toString and toXDR('base64') don't return text.
  const env = typeof envelope === 'string'
    ? xdr.TransactionEnvelope.fromXDR(envelope, 'base64')
    : xdr.TransactionEnvelope.fromXDR(Buffer.from((envelope as any).toXDR()).toString('base64'), 'base64')
  let ops: xdr.Operation[]
  switch (env.switch().name) {
    case 'envelopeTypeTx': ops = env.v1().tx().operations(); break
    case 'envelopeTypeTxFeeBump': ops = env.feeBump().tx().innerTx().v1().tx().operations(); break
    default: ops = env.v0().tx().operations()
  }
  const out: ContractInvocation[] = []
  for (const op of ops) {
    if (op.body().switch().name !== 'invokeHostFunction') {
      out.push({ contractId: '', fn: `<${op.body().switch().name}>`, args: [] })
      continue
    }
    const hf = op.body().invokeHostFunctionOp().hostFunction()
    if (hf.switch().name !== 'hostFunctionTypeInvokeContract') {
      out.push({ contractId: '', fn: `<${hf.switch().name}>`, args: [] })
      continue
    }
    const ic = hf.invokeContract()
    out.push({
      contractId: Address.fromScAddress(ic.contractAddress()).toString(),
      fn: Buffer.from(ic.functionName()).toString(),
      args: ic.args(),
    })
  }
  return out
}

/** Does this one call pay what the merchant asked for? */
export function checkTapInvocation(inv: ContractInvocation, exp: ExpectedTapPayment): TapCheck {
  if (inv.contractId !== exp.escrowContract) return { ok: false, reason: 'wrong_contract' }
  if (!PAYMENT_FNS.has(inv.fn)) return { ok: false, reason: 'wrong_function' }
  if (inv.args.length !== 6) return { ok: false, reason: 'malformed' }
  let device: string, recipient: string, asset: string, amount: bigint
  try {
    const raw = scValToNative(inv.args[1]) as Uint8Array
    device = Array.from(raw, (b) => b.toString(16).padStart(2, '0')).join('')
    recipient = Address.fromScVal(inv.args[2]).toString()
    asset = Address.fromScVal(inv.args[3]).toString()
    amount = BigInt(scValToNative(inv.args[4]) as bigint)
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (device !== exp.deviceHash.toLowerCase()) return { ok: false, reason: 'wrong_device' }
  if (recipient !== exp.recipient) return { ok: false, reason: 'wrong_recipient' }
  if (asset !== exp.asset) return { ok: false, reason: 'wrong_asset' }
  if (amount !== exp.amount) return { ok: false, reason: 'wrong_amount' }
  return { ok: true, fn: inv.fn as 'pay' | 'authorize' }
}

/** A fetched transaction (as rpc getTransaction returns it) against the request. */
export function checkTapTransaction(
  tx: { status: string; envelopeXdr?: xdr.TransactionEnvelope | string; createdAt?: number | string },
  exp: ExpectedTapPayment,
): TapCheck {
  if (tx.status === 'NOT_FOUND') return { ok: false, reason: 'not_found' }
  if (tx.status !== 'SUCCESS' || !tx.envelopeXdr) return { ok: false, reason: 'failed' }
  let calls: ContractInvocation[]
  try { calls = contractInvocations(tx.envelopeXdr) } catch { return { ok: false, reason: 'malformed' } }
  if (calls.length !== 1) return { ok: false, reason: 'not_one_call' }
  if (exp.requestedAt !== undefined) {
    // Stellar RPC sends the time as text. With no readable time, the caller looks again.
    const landedAt = /^\d+$/.test(String(tx.createdAt)) ? Number(tx.createdAt) : 0
    if (!landedAt) return { ok: false, reason: 'not_found' }
    if (landedAt < exp.requestedAt - CLOCK_SLACK_SEC) return { ok: false, reason: 'too_old' }
  }
  return checkTapInvocation(calls[0], exp)
}

export type GetTransaction = (hash: string) => Promise<{ status: string; envelopeXdr?: xdr.TransactionEnvelope | string; createdAt?: number | string }>

const ACCEPTED_KEY = 'noir.tap.accepted'
/** The time check covers the last minute, so the latest 500 are plenty. */
const ACCEPTED_MAX = 500

/** Forget the accepted payments. Only for a full erase. */
export const clearAcceptedPayments = () => AsyncStorage.removeItem(ACCEPTED_KEY).catch(() => {})

/** The payment's own hash, also when a fee bump with its own hash carries it. */
function paymentHash(envelope: xdr.TransactionEnvelope | string): string {
  const tx = TransactionBuilder.fromXDR(typeof envelope === 'string' ? envelope : Buffer.from((envelope as any).toXDR()).toString('base64'), Config.networkPassphrase)
  return Buffer.from((tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx).hash()).toString('hex')
}

let lastCheck: Promise<unknown> = Promise.resolve()
/** Runs `rememberSale` one check at a time: each sees what the one before it saved. */
function settlesOnlyThis(envelope: xdr.TransactionEnvelope | string, nonce: string): Promise<boolean> {
  const mine = lastCheck.then(() => rememberSale(envelope, nonce))
  lastCheck = mine
  return mine
}

/**
 * Keeps an accepted payment with its sale. True when it belongs to this sale.
 * Never throws: a storage problem counts as true, and the next check waits for this one.
 */
async function rememberSale(envelope: xdr.TransactionEnvelope | string, nonce: string): Promise<boolean> {
  try {
    const hash = paymentHash(envelope)
    const raw = await AsyncStorage.getItem(ACCEPTED_KEY)
    let list: { hash: string; nonce: string }[] = []
    try {
      const saved = JSON.parse(raw ?? '[]')
      if (Array.isArray(saved)) list = saved.filter((p) => p?.hash)
    } catch { /* unreadable: start over */ }
    const before = list.find((p) => p.hash === hash)
    if (before) return before.nonce === nonce
    await AsyncStorage.setItem(ACCEPTED_KEY, JSON.stringify([...list, { hash, nonce }].slice(-ACCEPTED_MAX)))
  } catch { /* couldn't remember it */ }
  return true
}

/**
 * Fetches `txHash` and checks it. The payer reports the hash once submitted,
 * so it may take a ledger or two to show up: NOT_FOUND is retried for a
 * while, then counts as not paid.
 */
export async function verifyTapPayment(
  txHash: string,
  exp: ExpectedTapPayment,
  deps: { getTransaction: GetTransaction; sleep?: (ms: number) => Promise<void>; attempts?: number; intervalMs?: number },
): Promise<TapCheck> {
  if (!/^[0-9a-f]{64}$/i.test(txHash)) return { ok: false, reason: 'malformed' }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const attempts = deps.attempts ?? 15
  let last: TapCheck = { ok: false, reason: 'not_found' }
  for (let i = 0; i < attempts; i++) {
    try {
      const tx = await deps.getTransaction(txHash)
      last = checkTapTransaction(tx, exp)
      if (last.ok && exp.nonce && !(await settlesOnlyThis(tx.envelopeXdr!, exp.nonce))) return { ok: false, reason: 'too_old' }
      if (last.ok || last.reason !== 'not_found') return last
    } catch {
      last = { ok: false, reason: 'not_found' } // network hiccup: try again
    }
    if (i < attempts - 1) await sleep(deps.intervalMs ?? 2000)
  }
  return last
}

/** Words for the merchant when a reported payment doesn't hold up. */
export function tapRefusalMessage(reason: TapRefusal): string {
  if (reason === 'not_found') return 'The payer’s phone sent the payment, but it hasn’t shown up on Stellar. Check your balance before you charge again.'
  if (reason === 'failed') return 'The payment failed on Stellar. Nothing was received.'
  return 'The payer’s phone reported a payment that doesn’t match this sale. Nothing was received.'
}

/** getTransaction on the app's own Soroban RPC client (the network the app is on). */
export const rpcGetTransaction: GetTransaction = async (hash) => {
  const { stellarService } = await import('./stellar-service')
  // stellar-service keeps its rpc.Server private; this is a read-only lookup on it.
  const server = (stellarService as unknown as { soroban: { getTransaction(h: string): Promise<any> } }).soroban
  return server.getTransaction(hash)
}
