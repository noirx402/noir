/**
 * Which token a card spends, and how amounts of it are written. Cards hold
 * USDC by default and XLM optionally, like the app (frontend/src/domain/x402.ts).
 * Every card amount carries its token: 5 USDC is never shown or moved as 5 XLM.
 * Cards run on Testnet only, so these are Testnet tokens.
 */
import { Asset, Networks } from '@stellar/stellar-sdk'

/** What a new card can hold and what a tap can be charged in. */
export type Unit = 'USDC' | 'XLM'
export const UNITS: Unit[] = ['USDC', 'XLM']
export const DEFAULT_UNIT: Unit = 'USDC'

/** Circle's Testnet USDC (frontend/src/domain/assets.ts KNOWN_ASSETS). */
export const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
export const USDC_FAUCET = 'https://faucet.circle.com'

export interface CardToken {
  /** The token contract that policies and escrows name. */
  contract: string
  /** "USDC", "XLM", or a short contract id for anything else. */
  label: string
  /** Null for a token Noir doesn't know. */
  unit: Unit | null
}

export const assetOf = (unit: Unit) => (unit === 'XLM' ? Asset.native() : new Asset('USDC', USDC_ISSUER))
const KNOWN: Record<Unit, CardToken> = {
  USDC: { contract: assetOf('USDC').contractId(Networks.TESTNET), label: 'USDC', unit: 'USDC' },
  XLM: { contract: assetOf('XLM').contractId(Networks.TESTNET), label: 'XLM', unit: 'XLM' },
}

export const tokenOf = (unit: Unit): CardToken => KNOWN[unit]
export const tokenInfo = (contract: string): CardToken =>
  UNITS.map(tokenOf).find((t) => t.contract === contract)
  ?? { contract, label: `${contract.slice(0, 4)}…${contract.slice(-4)}`, unit: null }

/**
 * The app's rule (x402.cardToken): a funded escrow decides, since it holds one
 * token. An empty one may switch, so then the policy's token wins, else the
 * escrow's last token, else USDC.
 */
export function pickCardToken(p: { escrowToken: string | null; escrow: bigint; policyAsset: string | null }): CardToken {
  if (p.escrowToken && p.escrow > 0n) return tokenInfo(p.escrowToken)
  const contract = p.policyAsset ?? p.escrowToken
  return contract ? tokenInfo(contract) : tokenOf(DEFAULT_UNIT)
}

/**
 * The app's default limits for a new card (CARD_LIMITS). A lost card can then
 * spend at most one day's limit, however much its tap balance holds.
 */
export const CARD_LIMITS: Record<Unit, { perPayment: number; daily: number }> = {
  USDC: { perPayment: 100, daily: 500 },
  XLM: { perPayment: 250, daily: 1_000 },
}

export const amountText = (n: number, digits = 7) => n.toLocaleString(undefined, { maximumFractionDigits: digits })
/** 12.5, 'USDC' → "12.5 USDC" */
export const money = (n: number, label: string, digits = 7) => `${amountText(n, digits)} ${label}`

/** "12 USDC and 3 XLM"; amounts of different tokens are never added together. */
export function moneyList(parts: { amount: number; label: string }[], joiner = ' and '): string {
  const sums = new Map<string, number>()
  for (const p of parts) if (p.amount > 0) sums.set(p.label, (sums.get(p.label) ?? 0) + p.amount)
  return [...sums].map(([label, n]) => money(n, label)).join(joiner)
}

/** Why a card holding `token` can't be charged in `unit`, or null when it can. */
export function wrongUnit(token: CardToken, unit: Unit): string | null {
  if (token.unit === unit) return null
  return token.unit
    ? `This card pays in ${token.unit}, not ${unit}. Nothing was charged. Choose ${token.unit}, check the amount and tap again.`
    : `This card pays in ${token.label}, which can’t be taken here. Nothing was charged.`
}

/** A card's limits in words. Only a policy that was read may say "no limit". */
export function limitText(units: bigint | null | undefined, asset: string | null | undefined, per: string, none: string): string {
  if (units == null || !asset) return 'Not set'
  return units === 0n ? none : `${money(Number(units) / 1e7, tokenInfo(asset).label)} ${per}`
}
