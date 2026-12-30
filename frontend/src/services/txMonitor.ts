import { stellarService } from './stellar-service'
import { useAppStore } from '@/store/useAppStore'
import type { Transaction } from '@/types'
import { formatAmount } from '@/lib/txFormat'
import { settleLocalTx } from '@/lib/localTx'

const POLL_INTERVAL_MS = 6000

let intervalId: ReturnType<typeof setInterval> | null = null

function notify(title: string, body: string) {
  try {
    const Notifications = require('expo-notifications')
    Notifications.scheduleNotificationAsync({
      content: { title, body, sound: true },
      trigger: null,
    })
  } catch {}
}

/**
 * Payments are valid for 30 seconds (TX_VALID_SECONDS in stellar-service, set
 * from Stellar's clock; keep it far below this). One that neither Soroban RPC nor Horizon
 * knows this long after it was made was never applied, and never can be.
 */
export const GIVE_UP_AFTER_MS = 5 * 60_000

export async function poll(now = Date.now()) {
  for (const hash of useAppStore.getState().pendingTxHashes) {
    try {
      let status: 'confirmed' | 'failed' | null = null
      let neverApplied = false

      const soroban = await stellarService.getTransactionStatus(hash)
      if (soroban.status === 'SUCCESS') status = 'confirmed'
      else if (soroban.status === 'FAILED') status = 'failed'

      if (!status) {
        const horizon = await stellarService.getPaymentStatus(hash)
        if (horizon !== 'not_found') status = horizon
        else {
          const made = useAppStore.getState().transactions.find((t) => t.stellarTxHash === hash)
          if (made && now - new Date(made.createdAt).getTime() > GIVE_UP_AFTER_MS) {
            status = 'failed'
            neverApplied = true
          }
        }
      }
      if (!status) continue

      // Read the store after the awaits: new payments may have been added since.
      const { transactions, removePendingTxHash, setTransactions } = useAppStore.getState()
      removePendingTxHash(hash)
      const tx = transactions.find((t) => t.stellarTxHash === hash)
      const final = status
      setTransactions(transactions.map((t) => (t.stellarTxHash === hash
        ? { ...t, status: final, ...(neverApplied ? { errorMessage: 'Stellar never received it, so nothing was sent.' } : {}) }
        : t)))

      const name = tx?.merchantName || 'Transaction'
      if (final === 'confirmed') {
        notify('Payment confirmed', tx ? `${name}: ${formatAmount(tx.amountCents)} ${tx.assetCode || 'XLM'}` : name)
      } else {
        notify('Payment failed', neverApplied ? `${name}: Stellar never received it, so nothing was sent.` : `${name}: open Activity for details.`)
      }
    } catch { /* couldn't ask; try again on the next poll */ }
  }
}

const APP_STARTED_AT = Date.now()
/**
 * A payment is valid for 30 seconds from when it is signed (TX_VALID_SECONDS),
 * which can be well after its entry was made. Once the app has been open for
 * longer than that, one sent before it closed can no longer arrive.
 */
const SETTLE_AFTER_START_MS = 60_000
let settling = false

/**
 * Payments still open from before the app was closed: nobody is waiting for
 * their answer any more, so look up what became of each and settle its entry.
 * Quiet: no notification. One still being sent now belongs to its own screen.
 */
export async function settleLeftovers(now = Date.now(), startedAt = APP_STARTED_AT) {
  const isOpen = (t: Transaction) => t.status === 'pending' && !t.stellarTxHash && !!t.sentHash && Date.parse(t.createdAt) < startedAt
  for (const { id, sentHash, createdAt } of useAppStore.getState().transactions.filter(isOpen)) {
    const hash = sentHash!
    try {
      const { status } = await stellarService.getTransactionStatus(hash)
      const found = status === 'SUCCESS' ? 'confirmed' : status === 'FAILED' ? 'failed' : await stellarService.getPaymentStatus(hash)
      if (found === 'not_found' && (now - Date.parse(createdAt) <= GIVE_UP_AFTER_MS || now - startedAt <= SETTLE_AFTER_START_MS)) continue
      // Read the store after the awaits: it may have changed since.
      if (!useAppStore.getState().transactions.some((t) => t.id === id && isOpen(t))) continue
      settleLocalTx(id, found === 'not_found'
        ? { status: 'failed', errorMessage: 'Stellar never received it, so nothing was sent.' }
        : { status: found, stellarTxHash: hash })
    } catch { /* couldn't ask; try again on the next round */ }
  }
}

export function startTxMonitor() {
  if (intervalId) return
  const round = () => {
    void poll()
    // One round of these at a time; the next one starts only when it has ended, also after an error.
    if (settling) return
    settling = true
    settleLeftovers().catch(() => {}).finally(() => { settling = false })
  }
  round()
  intervalId = setInterval(round, POLL_INTERVAL_MS)
}

export function stopTxMonitor() {
  if (intervalId) {
    clearInterval(intervalId)
    intervalId = null
  }
}
