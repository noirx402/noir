import { scValToNative, xdr, type rpc } from '@stellar/stellar-sdk'
import type { NoirContracts } from './networks.js'
import { toHex } from './bytes.js'
import { parseTagProfile, type NoirTagProfile } from './tagProfile.js'

/**
 * Every state change the three Noir contracts publish, decoded. These are the
 * hooks other apps react to: an agent appearing or being revoked, escrow moving,
 * a tap-to-pay authorization, a merchant claim.
 */
export type NoirEvent = NoirEventBase & (
  | { type: 'device.registered'; deviceHash: string; agent: string }
  | { type: 'device.revoked'; deviceHash: string }
  /** device_registry recorded or changed the tag's hardware profile (Sprint 2). */
  | { type: 'device.profile'; deviceHash: string; profile: NoirTagProfile }
  | { type: 'agent.registered'; deviceHash: string; agent: string }
  | { type: 'agent.revoked'; deviceHash: string }
  | { type: 'escrow.funded'; deviceHash: string; amount: bigint; token?: string }
  | { type: 'escrow.defunded'; deviceHash: string; amount: bigint; token?: string; owner?: string }
  | { type: 'escrow.swept'; deviceHash: string; amount: bigint; token?: string; owner?: string }
  | { type: 'payment.authorized'; deviceHash: string; merchant: string; amount: bigint; token?: string }
  | { type: 'payment.claimed'; merchant: string; amount: bigint; token?: string }
  | { type: 'payment.paid'; deviceHash: string; recipient: string; amount: bigint; token?: string }
)

export type NoirEventType = NoirEvent['type']

export interface NoirEventBase {
  /** Unique, stable event id from the RPC (safe to dedupe on). */
  id: string
  contractId: string
  ledger: number
  ledgerClosedAt: string
  txHash: string
}

export const NOIR_EVENT_TYPES: readonly NoirEventType[] = [
  'device.registered', 'device.revoked', 'device.profile',
  'agent.registered', 'agent.revoked',
  'escrow.funded', 'escrow.defunded', 'escrow.swept',
  'payment.authorized', 'payment.claimed', 'payment.paid',
]

/** Contract event topic symbol → our event type, per contract. */
const TOPICS: Record<keyof NoirContracts, Record<string, NoirEventType>> = {
  deviceRegistry: { register: 'device.registered', revoke: 'device.revoked', profile: 'device.profile' },
  agentRegistry: { agent_reg: 'agent.registered', agent_rev: 'agent.revoked' },
  paymentEscrow: {
    fund: 'escrow.funded',
    defund: 'escrow.defunded',
    sweep: 'escrow.swept',
    authorize: 'payment.authorized',
    claim: 'payment.claimed',
    pay: 'payment.paid',
  },
}

const hex = (v: xdr.ScVal) => toHex(scValToNative(v) as Uint8Array)
const addr = (v: xdr.ScVal) => String(scValToNative(v))
/**
 * Escrow event data: a bare i128 from contracts before 2026-12-23, or a map
 * since then ({amount|total|balance, token, owner?}). Both decode.
 */
function payload(v: xdr.ScVal): { amount: bigint; token?: string; owner?: string } {
  const n = scValToNative(v) as unknown
  if (typeof n === 'bigint' || typeof n === 'number') return { amount: BigInt(n) }
  if (n && typeof n === 'object') {
    const m = n as Record<string, unknown>
    const raw = m.amount ?? m.total ?? m.balance
    if (typeof raw !== 'bigint' && typeof raw !== 'number') throw new Error('no amount')
    const out: { amount: bigint; token?: string; owner?: string } = { amount: BigInt(raw) }
    if (m.token != null) out.token = String(m.token)
    if (m.owner != null) out.owner = String(m.owner)
    return out
  }
  throw new Error('bad payload')
}

/**
 * Turns one raw RPC event into a NoirEvent, or null when it is not one of the
 * known Noir events (other contracts, failed calls, future event kinds).
 */
export function decodeEvent(raw: rpc.Api.EventResponse, contracts: NoirContracts): NoirEvent | null {
  // RPC v30 no longer sends this field. A failed transaction has no events from our contracts
  // there, only fee events.
  if (raw.inSuccessfulContractCall === false) return null
  const contractId = raw.contractId?.contractId()
  const which = (Object.keys(contracts) as (keyof NoirContracts)[]).find((k) => contracts[k] === contractId)
  if (!which || raw.topic.length === 0) return null

  let symbol: string
  try { symbol = String(scValToNative(raw.topic[0])) } catch { return null }
  const type = TOPICS[which][symbol]
  if (!type) return null

  const base: NoirEventBase = {
    id: raw.id,
    contractId: contractId!,
    ledger: raw.ledger,
    ledgerClosedAt: raw.ledgerClosedAt,
    txHash: raw.txHash,
  }
  const [, t1, t2] = raw.topic
  try {
    switch (type) {
      case 'device.registered':
      case 'agent.registered':
        return { ...base, type, deviceHash: hex(t1), agent: addr(raw.value) }
      case 'device.profile':
        return { ...base, type, deviceHash: hex(t1), profile: parseTagProfile(raw.value) }
      case 'device.revoked':
      case 'agent.revoked':
        return { ...base, type, deviceHash: hex(t1) }
      case 'escrow.funded':
      case 'escrow.defunded':
      case 'escrow.swept':
        return { ...base, type, deviceHash: hex(t1), ...payload(raw.value) }
      case 'payment.authorized': {
        const { owner: _o, ...p } = payload(raw.value)
        return { ...base, type, deviceHash: hex(t1), merchant: addr(t2), ...p }
      }
      case 'payment.claimed': {
        const { owner: _o, ...p } = payload(raw.value)
        return { ...base, type, merchant: addr(t1), ...p }
      }
      case 'payment.paid': {
        const { owner: _o, ...p } = payload(raw.value)
        return { ...base, type, deviceHash: hex(t1), recipient: addr(t2), ...p }
      }
    }
  } catch {
    return null // malformed payload: skip rather than break a watcher
  }
}

/** JSON-safe copy (bigint amounts as decimal strings), e.g. for webhook bodies. */
export function eventToJSON(e: NoirEvent): Record<string, unknown> {
  return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]))
}
