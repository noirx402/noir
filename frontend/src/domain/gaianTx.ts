/**
 * Checks the Stellar transaction Gaian hands back for a QR Ph order BEFORE
 * the wallet signs it. Gaian builds it; the phone signs it; so the phone has
 * to prove it does only what the user approved:
 *
 *  - the source is this wallet and it is not a fee bump (the network needs no
 *    check: the phone signs with its own passphrase, which binds the signature);
 *  - every operation pays Gaian's deposit address, and only in the agreed
 *    token (a plain payment of exactly the order amount, or a path payment
 *    that delivers exactly that amount);
 *  - together they can't take more than the user confirmed: the order amount
 *    when paying in the settlement token, sendMax when paying in XLM;
 *  - nothing else: no trustline, signer, merge or data changes;
 *  - the fee is sane and the memo is the order's.
 *
 * Anything else is refused and nothing is signed.
 */
import { TransactionBuilder, FeeBumpTransaction, type Transaction, type Asset } from '@stellar/stellar-sdk'

export interface ExpectedGaianPayment {
  wallet: string
  networkPassphrase: string
  depositAddress: string
  /** The token Gaian must receive (USDC for QR Ph settlement). */
  settlement: { code: string; issuer: string }
  /** Exact settlement amount, 7-decimal string, as the order states. */
  settlementAmount: string
  /** What the wallet pays with. */
  source: 'XLM' | { code: string; issuer: string }
  /** For an XLM source: the most XLM the order may spend. */
  sendMax?: string
  memo?: string
  /** Unix seconds: the transaction must expire by then (order expiry + margin). */
  latestExpiry?: number
}

export interface CheckedGaianPayment {
  /** What leaves the wallet, in the source token. */
  spend: string
  spendAsset: string
  /** Network fee in XLM. */
  feeXlm: string
  ops: number
}

/** Above this the fee is not a normal Stellar fee and something is wrong. */
export const MAX_GAIAN_FEE_STROOPS = 1_000_000 // 0.1 XLM

const units = (s: string) => {
  if (!/^\d+(\.\d{1,7})?$/.test(s)) throw new Error(`Bad amount ${s}`)
  const [w, f = ''] = s.split('.')
  return BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, '0'))
}
const isAsset = (a: Asset, want: 'XLM' | { code: string; issuer: string }) =>
  want === 'XLM' ? a.isNative() : !a.isNative() && a.getCode() === want.code && a.getIssuer() === want.issuer

export class GaianTxRefused extends Error {
  constructor(reason: string) { super(`Payment refused before signing: ${reason}`); this.name = 'GaianTxRefused' }
}

export function checkGaianTransaction(xdrB64: string, e: ExpectedGaianPayment): CheckedGaianPayment {
  let tx: Transaction
  try {
    const parsed = TransactionBuilder.fromXDR(xdrB64, e.networkPassphrase)
    if (parsed instanceof FeeBumpTransaction) throw new GaianTxRefused('it is a fee-bump transaction')
    tx = parsed as Transaction
  } catch (err) {
    if (err instanceof GaianTxRefused) throw err
    throw new GaianTxRefused('it is not a valid Stellar transaction for this network')
  }
  if (tx.source !== e.wallet) throw new GaianTxRefused('it is not from your wallet')
  if (Number(tx.fee) > MAX_GAIAN_FEE_STROOPS) throw new GaianTxRefused(`the network fee (${Number(tx.fee) / 1e7} XLM) is far above normal`)
  if (!tx.operations.length) throw new GaianTxRefused('it has no payment')
  if (e.latestExpiry !== undefined) {
    const max = Number(tx.timeBounds?.maxTime ?? 0)
    if (!max) throw new GaianTxRefused('it never expires, so it could be submitted long after the order')
    if (max > e.latestExpiry) throw new GaianTxRefused('it stays valid long after the order expires')
  }
  if (e.source === 'XLM' && e.sendMax === undefined) throw new GaianTxRefused('the order gives no XLM limit')
  if (e.memo !== undefined) {
    const memo = tx.memo.value == null ? '' : typeof tx.memo.value === 'string' ? tx.memo.value : Buffer.from(tx.memo.value as any).toString('utf8')
    if (memo !== e.memo) throw new GaianTxRefused('its memo is not the order’s')
  }

  const want = units(e.settlementAmount)
  let delivered = 0n
  let spend = 0n
  /** The most all operations together can take from the wallet. */
  let most = 0n
  for (const op of tx.operations as any[]) {
    if (op.source && op.source !== e.wallet) throw new GaianTxRefused('an operation spends from another account')
    if (op.type === 'payment') {
      if (e.source === 'XLM') throw new GaianTxRefused('you chose XLM but it pays straight from a token')
      if (op.destination !== e.depositAddress) throw new GaianTxRefused('it pays someone other than Gaian’s deposit address')
      if (!isAsset(op.asset, e.settlement)) throw new GaianTxRefused(`it pays in ${op.asset.isNative() ? 'XLM' : op.asset.getCode()}, not ${e.settlement.code}`)
      if (!isAsset(op.asset, e.source)) throw new GaianTxRefused('it spends a token you didn’t choose')
      delivered += units(op.amount)
      spend += units(op.amount)
      most += units(op.amount)
    } else if (op.type === 'pathPaymentStrictReceive') {
      if (op.destination !== e.depositAddress) throw new GaianTxRefused('it pays someone other than Gaian’s deposit address')
      if (!isAsset(op.destAsset, e.settlement)) throw new GaianTxRefused(`it delivers ${op.destAsset.getCode?.() ?? 'XLM'}, not ${e.settlement.code}`)
      if (!isAsset(op.sendAsset, e.source)) throw new GaianTxRefused('it spends a token you didn’t choose')
      delivered += units(op.destAmount)
      spend += units(op.sendMax)
      // Nothing is traded when every token on the way is the same one, so exactly destAmount leaves.
      const noTrade = [op.sendAsset, ...op.path].every((a: Asset) => a.equals(op.destAsset))
      most += units(noTrade ? op.destAmount : op.sendMax)
    } else {
      throw new GaianTxRefused(`it contains a "${op.type}" operation`)
    }
  }
  if (delivered !== want) throw new GaianTxRefused(`it pays ${fmt(delivered)} ${e.settlement.code}, not ${e.settlementAmount}`)
  if (most > units(e.source === 'XLM' ? e.sendMax! : e.settlementAmount)) throw new GaianTxRefused('it may spend more than the quote')
  return {
    spend: fmt(spend),
    spendAsset: e.source === 'XLM' ? 'XLM' : e.source.code,
    feeXlm: (Number(tx.fee) / 1e7).toFixed(7).replace(/\.?0+$/, ''),
    ops: tx.operations.length,
  }
}

function fmt(u: bigint) {
  const f = (u % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '')
  return f ? `${u / 10_000_000n}.${f}` : `${u / 10_000_000n}`
}
