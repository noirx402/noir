/**
 * Shared presentation rules for a Transaction, so the dashboard, the history
 * list and the detail screen can never disagree about sign or wording.
 */
import type { Transaction } from '@/types'

// Local records written before on-chain history carried `direction`.
const LEGACY_INCOMING_NAMES = new Set(['NFC Receive', 'NFC Payment'])

/** Money coming in? On-chain history says so explicitly via `direction`. */
export function isIncomingTx(tx: Pick<Transaction, 'direction' | 'merchantName'>): boolean {
  if (tx.direction) return tx.direction === 'in'
  return LEGACY_INCOMING_NAMES.has(tx.merchantName)
}

/** A swap: a path payment from this account to itself. */
export function isSwapTx(tx: Pick<Transaction, 'swapFrom'>): boolean {
  return !!tx.swapFrom
}

/**
 * 1000000 cents → "10,000.00" (grouping done by hand; no Intl dependency).
 * Below 1, up to Stellar's 7 decimals are kept, so 0.0015 XLM is "0.0015",
 * not "0.00".
 */
export function formatAmount(amountCents: number): string {
  const negative = amountCents < 0
  const units = Math.abs(amountCents) / 100
  let fixed = units.toFixed(2)
  if (units > 0 && units < 1) {
    const precise = units.toFixed(7).replace(/0+$/, '')
    if (precise.split('.')[1].length > 2) fixed = precise
  }
  const [whole, frac] = fixed.split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}.${frac}`
}

/** A card limit to its last decimal, at least two: "100.00", "0.005". */
export function formatLimit(stroops: bigint): string {
  const whole = (stroops / 10_000_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${whole}.${(stroops % 10_000_000n).toString().padStart(7, '0').replace(/0{1,5}$/, '')}`
}

/** "+10,000.00 XLM" / "−25.00 XLM"; failed transactions moved nothing, so no sign. */
export function formatSignedAmount(tx: Pick<Transaction, 'direction' | 'merchantName' | 'amountCents' | 'assetCode' | 'status'> & Partial<Pick<Transaction, 'swapFrom'>>): string {
  const sign = tx.status === 'failed' ? '' : tx.swapFrom || isIncomingTx(tx) ? '+' : '−'
  return `${sign}${formatAmount(tx.amountCents ?? 0)} ${tx.assetCode || 'XLM'}`
}

/** What a swap spent, signed: "−5.00 XLM". Empty for anything else. */
export function formatSwapSpent(tx: Pick<Transaction, 'status'> & Partial<Pick<Transaction, 'swapFrom'>>): string {
  if (!tx.swapFrom) return ''
  return `${tx.status === 'failed' ? '' : '−'}${formatAmount(tx.swapFrom.amountCents)} ${tx.swapFrom.assetCode}`
}

/** "5.00 XLM → 10.69 USDC" for a swap; empty for anything else. */
export function formatSwapPair(tx: Pick<Transaction, 'amountCents' | 'assetCode'> & Partial<Pick<Transaction, 'swapFrom'>>): string {
  if (!tx.swapFrom) return ''
  return `${formatAmount(tx.swapFrom.amountCents)} ${tx.swapFrom.assetCode} → ${formatAmount(tx.amountCents)} ${tx.assetCode}`
}

/**
 * On-chain history names a record "Account funded · GABC…WXYZ". The title is
 * the part before the separator; the counterparty is shown on its own row.
 */
export function txTitle(tx: Pick<Transaction, 'merchantName'> & Partial<Pick<Transaction, 'status'>>): string {
  const title = (tx.merchantName || 'Transaction').split(' · ')[0]
  // A payment that failed was not sent, whatever it was called when it started.
  return tx.status === 'failed' && /^sent\b/i.test(title) ? 'Not sent' : title
}

/** Most failed payments to keep per account. */
const MAX_FAILED = 20

/**
 * Entries only this phone knows: payments still in flight, and ones that
 * failed. Horizon never lists them, so they are saved with the account.
 */
export function unlistedTransactions(transactions: Transaction[]): Transaction[] {
  let failed = 0
  return transactions.filter((t) => t.status === 'pending' || (t.status === 'failed' && t.id.startsWith('local-') && ++failed <= MAX_FAILED))
}

/** "GABCD…WXYZ" for a Stellar address; anything else is returned unchanged. */
export function shortAddress(value: string | null | undefined): string {
  if (!value) return ''
  return /^[GC][A-Z2-7]{55}$/.test(value) ? `${value.slice(0, 5)}…${value.slice(-5)}` : value
}

export interface RecentRecipient {
  address: string
  /** The last payment to them, e.g. "5.00 XLM". */
  lastAmount: string
  lastAt: string
}

/**
 * People this account paid most recently, newest first, one row each: for the
 * first Send screen. Swaps, failed payments, incoming ones, contract calls (but
 * not smart wallets paid with Send) and
 * this account itself are left out.
 */
export function recentRecipients(transactions: Transaction[], own: string | undefined, max = 4): RecentRecipient[] {
  const seen = new Set<string>()
  const out: RecentRecipient[] = []
  const sorted = [...transactions].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  for (const tx of sorted) {
    const to = tx.merchantId
    if (tx.direction !== 'out' || tx.swapFrom || tx.status === 'failed') continue
    // A smart wallet (C...) counts only when it was paid with Send, never a
    // contract Noir called (card funding and the like).
    const person = /^G[A-Z2-7]{55}$/.test(to) || (/^C[A-Z2-7]{55}$/.test(to) && /^Sent\b/.test(tx.merchantName))
    if (!person || to === own || seen.has(to)) continue
    seen.add(to)
    out.push({ address: to, lastAmount: `${formatAmount(tx.amountCents)} ${tx.assetCode}`, lastAt: tx.createdAt })
    if (out.length >= max) break
  }
  return out
}
