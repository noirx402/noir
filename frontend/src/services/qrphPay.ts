/**
 * Pay a QR Ph code through Gaian, via Noir's gateway (sdk/noir-api
 * /v1/gaian/*). Non-custodial: every request is signed by this wallet, the
 * gateway only adds Gaian's tenant credential, and the payment itself is a
 * Stellar transaction this phone checks (domain/gaianTx) and signs, sending
 * USDC (or XLM) straight to Gaian's deposit address. Noir never holds funds.
 */
import { TransactionBuilder, Keypair } from '@stellar/stellar-sdk'
import { relayAuthHeaders, requestAuthSubject } from '@noirx402/agent-sdk'
import { AppConfig } from '@/constants/config'
import { stellarService } from '@/services/stellar-service'
import { KNOWN_ASSETS } from '@/domain/assets'
import { checkGaianTransaction, GaianTxRefused, type CheckedGaianPayment } from '@/domain/gaianTx'

export interface QrPhQuote {
  quoteId: string
  fiatAmount: number
  fiatCurrency: string
  /** What Gaian must receive, in USDC. */
  settlementAmount: string
  settlementCurrency: string
  exchangeRate: string
  /** Gaian's protocol fee, USD. */
  protocolFeeUsd?: string
  /** Noir's service fee (Gaian's tenant fee, paid out to Noir), USD. */
  tenantFeeUsd?: string
  expiresAt: string
  qrInfo?: { beneficiaryName?: string; bankName?: string; accountNumber?: string }
}
export interface QrPhOrder {
  orderId: string; status: number; statusLabel: string; depositAddress: string; encodedTransaction: string
  expiresAt: string; memo?: string; sendMax?: string; settlementAmount: string; settlementCurrency: string
}
export type GaianStanding = 'APPROVED' | 'PENDING' | 'NOT_STARTED' | 'REJECTED'

export class KycRequiredError extends Error {
  constructor() { super('Verify your identity with Gaian once to pay QR Ph codes.'); this.name = 'KycRequiredError' }
}

/** Gaian statuses that end an order: completed, failed, cancelled, expired. */
const TERMINAL = new Set([10, 20, 21, 22])

export const qrPhAvailable = () => !!AppConfig.relayUrl

async function call<T>(secret: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  if (!AppConfig.relayUrl) throw new Error('QR Ph payments aren’t set up in this build.')
  const raw = body === undefined ? '' : JSON.stringify(body)
  const res = await fetch(`${AppConfig.relayUrl}${path}`, {
    method,
    body: raw || undefined,
    headers: { 'Content-Type': 'application/json', ...relayAuthHeaders(secret, 'gaian', requestAuthSubject(method, path, raw)) },
  })
  const json: any = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (json?.error?.code === 'gaian_ERR_KYC_REQUIRED') throw new KycRequiredError()
    throw new Error(json?.error?.message ?? `Gaian answered ${res.status}`)
  }
  return json as T
}

/** Creates the wallet's Gaian account if needed; returns its PH standing. */
export async function gaianStanding(secret: string): Promise<GaianStanding> {
  const r = await call<{ markets?: Record<string, { status: GaianStanding }> }>(secret, 'POST', '/v1/gaian/account', {})
  return r.markets?.PH?.status ?? 'NOT_STARTED'
}

/** Gaian's hosted identity check. Noir never sees the documents. */
export async function kycUrl(secret: string): Promise<string> {
  return (await call<{ url: string }>(secret, 'POST', '/v1/gaian/kyc-url', {})).url
}

export async function quoteQrPh(secret: string, qrString: string, amountPhp: number): Promise<QrPhQuote> {
  return call<QrPhQuote>(secret, 'POST', '/v1/gaian/quote', { qrString, amount: amountPhp, country: 'PH' })
}

/** Slippage allowed on top of the live XLM price for an XLM-funded QR Ph payment. */
export const QRPH_XLM_SLIPPAGE = 0.02

/** The most XLM the user agrees to spend for `usdc`: live path price + 2 %. Null when there's no market. */
export async function xlmLimitFor(usdc: string): Promise<string | null> {
  const q = await stellarService.receiveQuote({ from: 'native', to: usdcRef(), amount: usdc })
  if (!q) return null
  return (Number(q.send) * (1 + QRPH_XLM_SLIPPAGE)).toFixed(7)
}

export const usdcRef = () => {
  const u = KNOWN_ASSETS[stellarService.networkName as 'testnet' | 'mainnet'].find((a) => a.code === 'USDC')!
  return { code: u.code, issuer: u.issuer }
}

/**
 * Place the order, check Gaian's transaction, sign it here and submit it to
 * Stellar, then tell Gaian the hash. Throws GaianTxRefused (nothing signed)
 * if the transaction does anything but pay the order.
 */
export async function payQrPh(secret: string, quote: QrPhQuote, source: 'USDC' | 'XLM', maxXlm?: string): Promise<{ orderId: string; hash: string; checked: CheckedGaianPayment }> {
  const order = await call<QrPhOrder>(secret, 'POST', '/v1/gaian/orders', { quoteId: quote.quoteId, sourceAsset: source })
  const kp = Keypair.fromSecret(secret)
  const usdc = usdcRef()
  checkOrderAgainstQuote(order, quote, source, maxXlm)
  const checked = checkGaianTransaction(order.encodedTransaction, {
    wallet: kp.publicKey(),
    networkPassphrase: stellarService.passphrase,
    depositAddress: order.depositAddress,
    settlement: usdc,
    // What the user saw and approved, not what the order says.
    settlementAmount: quote.settlementAmount,
    source: source === 'XLM' ? 'XLM' : usdc,
    sendMax: source === 'XLM' ? maxXlm : undefined,
    memo: order.memo,
    latestExpiry: latestExpiryOf(order, quote),
  })
  const tx = TransactionBuilder.fromXDR(order.encodedTransaction, stellarService.passphrase)
  tx.sign(kp)
  const hash = await stellarService.submitSignedXdr(tx.toXDR())
  await reportHash(secret, order.orderId, hash).catch(() => void reportHashLater(secret, order.orderId, hash))
  return { orderId: order.orderId, hash, checked }
}

const reportHash = (secret: string, orderId: string, hash: string) =>
  call(secret, 'POST', `/v1/gaian/orders/${orderId}/verify`, { transactionHash: hash })

/** Waits between further tries when the gateway didn't hear the hash. Nobody waits for these. */
const REPORT_RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000]

async function reportHashLater(secret: string, orderId: string, hash: string): Promise<void> {
  for (const ms of REPORT_RETRY_MS) {
    await new Promise((r) => setTimeout(r, ms))
    if (await reportHash(secret, orderId, hash).then(() => true, () => false)) return
  }
}

/** Seconds of slack after the order's expiry before its transaction must be dead. */
const EXPIRY_MARGIN_S = 120

function latestExpiryOf(order: QrPhOrder, quote: QrPhQuote): number {
  const t = Date.parse(order.expiresAt || quote.expiresAt)
  // No readable expiry: allow the usual 30-minute order lifetime from now.
  return Math.floor((Number.isFinite(t) ? t : Date.now() + 30 * 60_000) / 1000) + EXPIRY_MARGIN_S
}

/**
 * The order comes from the gateway together with the transaction, so it can't
 * vouch for itself: it has to match the quote the user confirmed.
 */
export function checkOrderAgainstQuote(order: QrPhOrder, quote: QrPhQuote, source: 'USDC' | 'XLM', maxXlm?: string): void {
  const same = (a: string, b: string) => Number(a).toFixed(7) === Number(b).toFixed(7)
  if (!same(order.settlementAmount, quote.settlementAmount)) {
    throw new GaianTxRefused(`the order asks for ${order.settlementAmount} USDC, not the ${quote.settlementAmount} USDC you confirmed`)
  }
  if (source === 'XLM') {
    if (!maxXlm) throw new GaianTxRefused('no XLM limit was confirmed')
    if (!order.sendMax) throw new GaianTxRefused('the order gives no XLM limit')
    if (Number(order.sendMax) > Number(maxXlm)) throw new GaianTxRefused(`the order may spend ${order.sendMax} XLM, more than the ${maxXlm} XLM you confirmed`)
  }
}

/** Polls the order until Gaian finishes it (or ~2 minutes pass). */
export async function waitForQrPhOrder(secret: string, orderId: string, onStatus?: (label: string) => void): Promise<{ status: number; statusLabel: string; done: boolean }> {
  for (let i = 0; i < 40; i++) {
    const s = await call<{ status: number; statusLabel: string; terminal?: boolean }>(secret, 'GET', `/v1/gaian/orders/${orderId}`)
    onStatus?.(s.statusLabel)
    if (s.terminal || TERMINAL.has(s.status)) return { ...s, done: true }
    await new Promise((r) => setTimeout(r, 3000))
  }
  return { status: -1, statusLabel: 'Still processing', done: false }
}
