import { wipeAllAccounts } from '@/services/accounts'
import { lockSession } from '@/services/session'
import { x402 } from '@/domain/x402'
import { useAppStore } from '@/store/useAppStore'

/** What every "erase" question says is lost. One text, so no screen promises less. */
export const ERASE_MESSAGE =
  'This removes every account and card key from this phone. Without the recovery phrase of each account, its funds are lost for good.'

/** Erase every account, its keys, the password and all app data on this phone. */
export async function eraseWallet(): Promise<void> {
  await wipeAllAccounts()
  await x402.clearAllAgents()
  useAppStore.getState().reset()
  lockSession()
}
