/**
 * Swaps on the Stellar DEX: path payments to your own account. The network
 * finds the route (order books and liquidity pools); the wallet signs one
 * transaction that either delivers at least `minReceive` or fails whole.
 * No Noir server is involved.
 */
import type { AssetRef } from './assets'

export type SwapAsset = AssetRef | 'native'

/** Default slippage tolerance: 0.5%. */
export const DEFAULT_SLIPPAGE_BPS = 50
/** Never accept more than 5%: past that the quote is too stale or the market too thin. */
export const MAX_SLIPPAGE_BPS = 500

const SCALE = 10_000_000n // Stellar amounts have 7 decimals

/** "12.3456789" → 123456789n stroops. Throws on anything that isn't a plain positive amount. */
export function toUnits(amount: string): bigint {
  const s = amount.trim()
  if (!/^\d+(\.\d{1,7})?$/.test(s)) throw new Error('Enter an amount with at most 7 decimal places.')
  const [whole, frac = ''] = s.split('.')
  return BigInt(whole) * SCALE + BigInt(frac.padEnd(7, '0'))
}

export function fromUnits(units: bigint): string {
  const whole = units / SCALE
  const frac = (units % SCALE).toString().padStart(7, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole.toString()
}

/** The least the swap may deliver: the quote less the slippage tolerance, rounded down. */
export function minReceive(quoted: string, slippageBps: number = DEFAULT_SLIPPAGE_BPS): string {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new Error(`Slippage must be between 0% and ${MAX_SLIPPAGE_BPS / 100}%.`)
  }
  const q = toUnits(quoted)
  const min = (q * BigInt(10_000 - slippageBps)) / 10_000n
  if (min <= 0n) throw new Error('This amount is too small to swap.')
  return fromUnits(min)
}

/** Units of `to` per one unit of `from`, for display ("1 XLM ≈ 0.2171 USDC"). */
export function rate(send: string, receive: string): number {
  const s = Number(send)
  return s > 0 ? Number(receive) / s : 0
}

export function sameAsset(a: SwapAsset, b: SwapAsset): boolean {
  if (a === 'native' || b === 'native') return a === b
  return a.code === b.code && a.issuer === b.issuer
}

export function swapLabel(a: SwapAsset): string {
  return a === 'native' ? 'XLM' : a.code
}
