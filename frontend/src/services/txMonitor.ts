import { stellarService } from './stellar-service'
import { useAppStore } from '@/store/useAppStore'
import { formatAmount } from '@/lib/txFormat'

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

export function startTxMonitor() {
  if (intervalId) return
  void poll()
  intervalId = setInterval(() => void poll(), POLL_INTERVAL_MS)
}

export function stopTxMonitor() {
  if (intervalId) {
    clearInterval(intervalId)
    intervalId = null
  }
}
