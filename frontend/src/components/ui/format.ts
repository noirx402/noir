/**
 * Display rules for lists (DESIGN.md §4 "Amounts"). Presentation only: never
 * feed these strings back into a payment.
 */
import type { Transaction } from '@/types'

const group = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/**
 * A balance as lists show it: always 2 decimals, cut rather than rounded up
 * (never more than you own), and "<0.01" for a balance too small to show, so
 * money you do have never reads as 0.00. Detail screens use `formatFullAmount`.
 */
export function formatListAmount(amount: number | string): string {
  const n = Number(amount)
  if (!Number.isFinite(n) || n <= 0) return '0.00'
  // 7 decimals is Stellar's precision; cutting the string avoids 1.15 → 1.14.
  const [whole, frac] = n.toFixed(7).split('.')
  const shown = `${group(whole)}.${frac.slice(0, 2)}`
  return shown === '0.00' && /[1-9]/.test(frac) ? '<0.01' : shown
}

/** Full Stellar precision: at least 2 decimals, up to 7. */
export function formatFullAmount(amount: number | string): string {
  const raw = String(amount)
  // Horizon sends plain decimal strings: keep every digit instead of going through a float.
  const plain = /^\d+(\.\d+)?$/.test(raw) ? raw : (Number(amount) || 0).toFixed(7)
  const [whole, frac = ''] = plain.split('.')
  return `${group(whole)}.${frac.slice(0, 7).replace(/0+$/, '').padEnd(2, '0')}`
}

/** What a history row says under the title: who it was with, if the record names them. */
export function txCounterparty(tx: Pick<Transaction, 'merchantName'>): string {
  return (tx.merchantName || '').split(' · ').slice(1).join(' · ')
}

/** "4:05 PM" today, "Dec 20" earlier this year, "Dec 20, 2025" before that. */
export function shortWhen(iso: string | null | undefined, now: Date = new Date()): string {
  const d = iso ? new Date(iso) : now
  if (Number.isNaN(d.getTime())) return ''
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return d.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
}
