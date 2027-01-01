import { stellarService } from '@/services/stellar-service'
import { toStellarAmount } from '@/lib/stellarAccount'
import { startLocalTx, noteSent, settleLocalTx } from '@/lib/localTx'
import { useAppStore } from '@/store/useAppStore'

/** A payment that didn't return a success. `unconfirmedHash` is set when Stellar never answered. */
class SubmitError extends Error {
  constructor(message: string, readonly unconfirmedHash?: string) { super(message) }
}

/**
 * Stellar refused it: Failed. No answer: keep it Pending with its hash and let
 * txMonitor find out, so Activity never says "failed" about money that moved.
 */
export function settleFailure(localId: string, e: any, message?: string): void {
  if (e?.unconfirmedHash) {
    settleLocalTx(localId, { stellarTxHash: e.unconfirmedHash })
    useAppStore.getState().addPendingTxHash(e.unconfirmedHash)
    return
  }
  settleLocalTx(localId, { status: 'failed', errorMessage: message ?? e?.message ?? 'Transaction failed' })
}

/**
 * Send XLM from the main wallet. Records the payment in Activity as Pending
 * before submitting and settles it either way. Throws the raw error on
 * failure (callers humanize it).
 */
export async function sendXlm(params: {
  destination: string
  amountXlm: number
  memo?: string
  /** Absent = text memo. See stellarService.submitPayment. */
  memoType?: 'id' | 'hash' | 'return'
  /** Activity label, e.g. "Sent · GABC…WXYZ". */
  label: string
}): Promise<string> {
  const localId = startLocalTx({
    merchantName: params.label,
    merchantId: params.destination,
    amountCents: params.amountXlm * 100, // unrounded: 0.0015 XLM must not read as 0.00
    direction: 'out',
  })
  try {
    const { walletService } = await import('@/services/wallet')
    const keys = await walletService.loadKeys()
    if (!keys?.stellarSecret) throw new Error('Wallet not initialized')
    const result = await stellarService.submitPayment({
      sourceSecret: keys.stellarSecret,
      destination: params.destination,
      amount: toStellarAmount(params.amountXlm),
      memo: params.memo?.trim() || undefined,
      memoType: params.memoType,
      beforeSend: noteSent(localId),
    })
    if ('error' in result) throw new SubmitError(result.error, result.unconfirmedHash)
    settleLocalTx(localId, { stellarTxHash: result.hash, status: 'confirmed' })
    stellarService.invalidateBalance(keys.stellarPublic)
    return result.hash
  } catch (e: any) {
    settleFailure(localId, e)
    throw e
  }
}

/**
 * Send a token (not XLM) from the main wallet. The recipient must already
 * hold a trustline for it; check with recipientAccepts first for a clear
 * message instead of Stellar's op_no_trust.
 */
export async function sendToken(params: {
  destination: string
  code: string
  issuer: string
  /** Decimal string, at most 7 places. */
  amount: string
  memo?: string
  memoType?: 'id' | 'hash' | 'return'
  label: string
}): Promise<string> {
  const localId = startLocalTx({
    merchantName: params.label,
    merchantId: params.destination,
    amountCents: Number(params.amount) * 100,
    direction: 'out',
    assetCode: params.code,
  })
  try {
    const { walletService } = await import('@/services/wallet')
    const keys = await walletService.loadKeys()
    if (!keys?.stellarSecret) throw new Error('Wallet not initialized')
    const result = await stellarService.submitPayment({
      sourceSecret: keys.stellarSecret,
      destination: params.destination,
      amount: params.amount,
      assetCode: params.code,
      assetIssuer: params.issuer,
      memo: params.memo?.trim() || undefined,
      memoType: params.memoType,
      beforeSend: noteSent(localId),
    })
    if ('error' in result) throw new SubmitError(result.error, result.unconfirmedHash)
    settleLocalTx(localId, { stellarTxHash: result.hash, status: 'confirmed' })
    stellarService.invalidateBalance(keys.stellarPublic)
    return result.hash
  } catch (e: any) {
    settleFailure(localId, e)
    throw e
  }
}
