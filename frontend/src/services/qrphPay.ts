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
import { checkGaianTransaction, type CheckedGaianPayment } from '@/domain/gaianTx'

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

export const usdcRef = () => {
  const u = KNOWN_ASSETS[stellarService.networkName as 'testnet' | 'mainnet'].find((a) => a.code === 'USDC')!
  return { code: u.code, issuer: u.issuer }
}

/**
 * Place the order, check Gaian's transaction, sign it here and submit it to
 * Stellar, then tell Gaian the hash. Throws GaianTxRefused (nothing signed)
 * if the transaction does anything but pay the order.
 */
export async function payQrPh(secret: string, quote: QrPhQuote, source: 'USDC' | 'XLM'): Promise<{ orderId: string; hash: string; checked: CheckedGaianPayment }> {
  const order = await call<QrPhOrder>(secret, 'POST', '/v1/gaian/orders', { quoteId: quote.quoteId, sourceAsset: source })
  const kp = Keypair.fromSecret(secret)
  const usdc = usdcRef()
  const checked = checkGaianTransaction(order.encodedTransaction, {
    wallet: kp.publicKey(),
    networkPassphrase: stellarService.passphrase,
    depositAddress: order.depositAddress,
    settlement: usdc,
    settlementAmount: order.settlementAmount,
    source: source === 'XLM' ? 'XLM' : usdc,
    sendMax: order.sendMax,
    memo: order.memo,
  })
  const tx = TransactionBuilder.fromXDR(order.encodedTransaction, stellarService.passphrase)
  tx.sign(kp)
  const hash = await stellarService.submitSignedXdr(tx.toXDR())
  await call(secret, 'POST', `/v1/gaian/orders/${order.orderId}/verify`, { transactionHash: hash }).catch(() => {})
  return { orderId: order.orderId, hash, checked }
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
