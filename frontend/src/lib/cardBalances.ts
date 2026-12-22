import { x402, tokenLabel } from '@/domain/x402'
import { logger } from '@/lib/logger'
import { formatAmount } from '@/lib/txFormat'
import type { Device } from '@/types'

/** On-chain money behind one linked card, in cents (2-dp display units). null = not loaded. */
export interface CardBalance {
  /** XLM held by the card's agent wallet. On a card that pays in another token it only covers fees. */
  agentCents: number | null
  /** Tap balance locked in the payment escrow, in the card's own token. */
  tapCents: number | null
  /** The token the card pays with ("USDC", "XLM"…). null = not loaded. */
  unit: string | null
}

/**
 * The one balance shown for a card everywhere, in the card's own token. The
 * agent wallet holds XLM, so it counts only on an XLM card: adding it to a
 * USDC balance would mix two currencies. null = not loaded.
 */
export function cardTotalCents(b: CardBalance | null | undefined): number | null {
  if (!b || !b.unit) return null
  if (b.unit !== 'XLM') return b.tapCents
  if (b.agentCents == null && b.tapCents == null) return null
  return (b.agentCents ?? 0) + (b.tapCents ?? 0)
}

/** Sum of all cards, kept apart per token, largest first. Never adds two currencies. */
export function cardTotalsByUnit(balances: (CardBalance | null | undefined)[]): { unit: string; cents: number }[] {
  const sums = new Map<string, number>()
  for (const b of balances) {
    const cents = cardTotalCents(b)
    if (cents != null) sums.set(b!.unit!, (sums.get(b!.unit!) ?? 0) + cents)
  }
  const all = Array.from(sums, ([unit, cents]) => ({ unit, cents })).sort((a, b) => b.cents - a.cents)
  const funded = all.filter((t) => t.cents > 0)
  return funded.length ? funded : all.slice(0, 1)
}

/** "120.00 USDC + 5.00 XLM"; "—" when nothing has loaded. */
export function formatCardTotals(totals: { unit: string; cents: number }[]): string {
  return totals.length ? totals.map((t) => `${formatAmount(t.cents)} ${t.unit}`).join(' + ') : '—'
}

/** Reads every card's token, agent-wallet and tap balances in parallel, keyed by device id. */
export async function loadCardBalances(devices: Device[], owner?: string): Promise<Record<string, CardBalance>> {
  const agents = await x402.listAgents().catch(() => [])
  const entries = await Promise.all(devices.map(async (d): Promise<[string, CardBalance]> => {
    const agent = agents.find((a) => a.deviceHash === d.deviceUidHash) ?? agents.find((a) => a.publicKey === d.agentPublicKey)
    let tapCents: number | null = null
    let unit: string | null = null
    if (owner) {
      const [tap, token] = await Promise.allSettled([
        x402.getEscrowBalance(d.deviceUidHash, owner),
        x402.cardToken(d.deviceUidHash, owner),
      ])
      if (tap.status === 'fulfilled') tapCents = Number(tap.value / 100_000n)
      else logger.debug('card balances: escrow read failed', tap.reason?.message)
      if (token.status === 'fulfilled') unit = tokenLabel(token.value)
    }
    return [d.id, { agentCents: agent ? Math.round(agent.balanceStroops / 100_000) : null, tapCents, unit }]
  }))
  return Object.fromEntries(entries)
}
