import { stellarService } from '@/services/stellar-service'
import { useAppStore } from '@/store/useAppStore'
import { spendableBalance } from '@/lib/stellarAccount'
import type { AssetRef } from '@/domain/assets'

/** XLM locked per trustline while it exists (one base reserve). */
export const TRUSTLINE_RESERVE_XLM = 0.5

async function walletSecret(): Promise<{ secret: string; pub: string }> {
  const { walletService } = await import('@/services/wallet')
  const keys = await walletService.loadKeys()
  if (!keys?.stellarSecret) throw new Error('Unlock your wallet first.')
  return { secret: keys.stellarSecret, pub: keys.stellarPublic }
}

/** Re-reads the wallet's balances (XLM and tokens) into the store. */
export async function refreshBalances(pub: string): Promise<void> {
  stellarService.invalidateBalance(pub)
  const { network } = useAppStore.getState()
  const b = await stellarService.getBalanceStrict(pub)
  // The account or network was switched meanwhile: this is no longer its balance.
  const now = useAppStore.getState()
  if (now.network !== network || (now.user && now.user.stellarPublicKey !== pub)) return
  useAppStore.getState().setBalance({ xlm: b.xlm, subentryCount: b.subentryCount, tokens: b.tokens })
}

/** Opens a trustline. Checks the issuer exists and there's XLM for the reserve first. */
export async function addToken(a: AssetRef): Promise<string> {
  const { secret, pub } = await walletSecret()
  const { balance } = useAppStore.getState()
  if (balance.tokens?.some((t) => t.code === a.code && t.issuer === a.issuer)) throw new Error(`${a.code} is already in your wallet.`)
  if (spendableBalance(balance.xlm, balance.subentryCount ?? 0) < TRUSTLINE_RESERVE_XLM) {
    throw new Error(`Adding a token sets aside ${TRUSTLINE_RESERVE_XLM} XLM. Add some XLM first.`)
  }
  if (!(await stellarService.accountExists(a.issuer))) throw new Error('That issuer doesn’t exist on this network.')
  const r = await stellarService.changeTrust({ sourceSecret: secret, code: a.code, issuer: a.issuer })
  if ('error' in r) throw new Error(r.error)
  await refreshBalances(pub).catch(() => {})
  return r.hash
}

/** Closes a trustline (zero balance only); its 0.5 XLM reserve is freed. */
export async function removeToken(a: AssetRef): Promise<string> {
  const { secret, pub } = await walletSecret()
  const r = await stellarService.changeTrust({ sourceSecret: secret, code: a.code, issuer: a.issuer, remove: true })
  if ('error' in r) throw new Error(r.error)
  await refreshBalances(pub).catch(() => {})
  return r.hash
}

/**
 * Swap on the Stellar DEX, signed on this phone. `to` gets its trustline in
 * the same transaction if the wallet doesn't hold it yet. `received` is what
 * actually arrived, when the result could be read.
 */
export async function swapTokens(p: {
  from: import('@/domain/swap').SwapAsset; to: import('@/domain/swap').SwapAsset
  sendAmount: string; minReceive: string; path: import('@/domain/swap').SwapAsset[]
}): Promise<{ hash: string; received?: string }> {
  const { secret, pub } = await walletSecret()
  const r = await stellarService.submitSwap({ sourceSecret: secret, ...p })
  if ('error' in r) throw new Error(r.error)
  await refreshBalances(pub).catch(() => {})
  return { hash: r.hash, received: r.received }
}
