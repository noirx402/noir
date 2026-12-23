/**
 * "Your card paid" notifications (issue #H). Pure, so it can be unit-tested;
 * paymentNotifier feeds it decoded payment_escrow events.
 */
import type { NoirEvent } from '@noirx402/agent-sdk'

export interface CardPaymentNotice {
  id: string
  title: string
  body: string
}

const xlm = (stroops: bigint) => (Number(stroops) / 1e7).toLocaleString(undefined, { maximumFractionDigits: 7 })
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

/** One notice per payment authorized from one of `cards` (device hash → label). */
export function cardPaymentNotices(events: (NoirEvent | null)[], cards: Map<string, string>): CardPaymentNotice[] {
  const out: CardPaymentNotice[] = []
  for (const e of events) {
    if (!e || e.type !== 'payment.authorized') continue
    const label = cards.get(e.deviceHash)
    if (!label) continue
    out.push({
      id: e.id,
      title: `${label} paid ${xlm(e.amount)} XLM`,
      body: `To ${short(e.merchant)}. Not you? Freeze the card in Noir.`,
    })
  }
  return out
}
