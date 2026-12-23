import { create } from 'zustand'
import { logger } from '@/lib/logger'
import { refreshBalances } from '@/lib/tokens'
import { stellarService } from '@/services/stellar-service'
import { useAppStore } from '@/store/useAppStore'

/** Accounts Friendbot is opening right now, so Home says so instead of offering to do it. */
export const useFunding = create<{ accounts: string[] }>(() => ({ accounts: [] }))

/**
 * Open a new account with free test XLM, in the background. Testnet only, and
 * a no-op for an account that already exists. If it fails, Home offers it
 * again (TestnetFaucetBanner). Resolves to whether the account is open.
 */
export async function fundNewAccount(pub: string): Promise<boolean> {
  if (stellarService.networkName !== 'testnet') return false
  if (useFunding.getState().accounts.includes(pub)) return false
  useFunding.setState((s) => ({ accounts: [...s.accounts, pub] }))
  try {
    const funded = await stellarService.fundAccount(pub)
    if (!funded) logger.warn('Account funding failed. Home will offer it again.')
    else if (useAppStore.getState().user?.stellarPublicKey === pub) await refreshBalances(pub).catch(() => {})
    return funded
  } catch (e: any) {
    logger.warn('Account funding error:', e?.message)
    return false
  } finally {
    useFunding.setState((s) => ({ accounts: s.accounts.filter((a) => a !== pub) }))
  }
}
