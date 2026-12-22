import { stellarService } from '@/services/stellar-service'
import { useAppStore } from '@/store/useAppStore'

/**
 * Re-reads the wallet balance from Horizon and stores it. A failed read keeps
 * the last known balance: only a never-funded account is a real 0, and a slow
 * network must not make the wallet look empty. Returns whether it was read.
 */
export async function refreshStoredBalance(publicKey: string): Promise<boolean> {
  stellarService.invalidateBalance(publicKey)
  const network = useAppStore.getState().network
  try {
    const onChain = await stellarService.getBalanceStrict(publicKey)
    const s = useAppStore.getState()
    // An answer for another account or network is not about what's on screen.
    if (s.network !== network || (s.user?.stellarPublicKey && s.user.stellarPublicKey !== publicKey)) return false
    s.setBalance({ xlm: onChain.xlm, subentryCount: onChain.subentryCount, tokens: onChain.tokens })
    return true
  } catch {
    return false
  }
}
