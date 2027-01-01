import { allCardHashes, wipeAllAccounts } from '@/services/accounts'
import { clearRelaySettings } from '@/services/paymentRelay'
import { lockSession } from '@/services/session'
import { clearAcceptedPayments } from '@/services/tapPaymentCheck'
import { x402 } from '@/domain/x402'
import { useAppStore } from '@/store/useAppStore'

/** What every "erase" question says is lost. One text, so no screen promises less. */
export const ERASE_MESSAGE =
  'This removes every account and card key from this phone. Without the recovery phrase of each account, its funds are lost for good.'

/** Erase every account, its keys, the password, card settings and all app data on this phone. */
export async function eraseWallet(): Promise<void> {
  // First: erasing the accounts also erases the list of their cards.
  const cards = await allCardHashes().catch(() => useAppStore.getState().devices.map((d) => d.deviceUidHash))
  await wipeAllAccounts()
  await x402.clearAllAgents()
  for (const hash of cards) await x402.clearCardSettings(hash)
  await clearRelaySettings(cards)
  await clearAcceptedPayments()
  useAppStore.getState().reset()
  lockSession()
}
