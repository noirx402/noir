import { describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { NoirAgentClient, startWebhookRelay, TESTNET, type NoirEvent, type WatchOptions } from '../src/index.js'

const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const OTHER = TESTNET.contracts.deviceRegistry // any other contract address
const shop = Keypair.random().publicKey()
const base = { contractId: TESTNET.contracts.paymentEscrow, ledger: 100, ledgerClosedAt: '2026-10-09T00:00:00Z', txHash: 'f'.repeat(64) }
const deviceHash = 'ab'.repeat(32)
const EVENTS: NoirEvent[] = [
  { ...base, id: 'auth-xlm', type: 'payment.authorized', deviceHash, merchant: shop, amount: 5n, token: XLM },
  { ...base, id: 'auth-other', type: 'payment.authorized', deviceHash, merchant: shop, amount: 5n, token: OTHER },
  { ...base, id: 'paid-xlm', type: 'payment.paid', deviceHash, recipient: shop, amount: 5n, token: XLM },
  { ...base, id: 'paid-other', type: 'payment.paid', deviceHash, recipient: shop, amount: 5n, token: OTHER },
  { ...base, id: 'auth-unnamed', type: 'payment.authorized', deviceHash, merchant: shop, amount: 5n },
  { ...base, id: 'revoked', type: 'device.revoked', deviceHash },
]

/** A client whose one page of events is `EVENTS`. */
function client() {
  const noir = new NoirAgentClient()
  noir.getEvents = async () => ({ events: EVENTS, cursor: `${100n << 32n}-1`, latestLedger: 100 })
  return noir
}

const watched = async (filter: Partial<WatchOptions>) => {
  const ids: string[] = []
  const stop = client().watch({ ...filter, onEvent: (e) => { ids.push(e.id) } })
  await new Promise((r) => setTimeout(r, 20))
  stop()
  return ids
}

describe('token filter', () => {
  it('passes only events in that token', async () => {
    expect(await watched({ token: XLM })).toEqual(['auth-xlm', 'paid-xlm'])
    expect(await watched({ token: XLM, types: ['payment.paid'] })).toEqual(['paid-xlm'])
    expect(await watched({ token: XLM, merchant: shop })).toEqual(['auth-xlm'])
  })

  it('is off by default, and merchant still matches only merchant', async () => {
    expect(await watched({})).toEqual(EVENTS.map((e) => e.id))
    expect(await watched({ merchant: shop })).toEqual(['auth-xlm', 'auth-other', 'auth-unnamed'])
  })

  it('applies to the webhook relay', async () => {
    const ids: string[] = []
    const stop = startWebhookRelay(client(), {
      url: 'https://shop.example/hook', secret: 's', token: XLM,
      fetchImpl: async () => new Response(null, { status: 204 }), onDelivery: (e) => { ids.push(e.id) },
    })
    await vi.waitFor(() => expect(ids).toEqual(['auth-xlm', 'paid-xlm']), { timeout: 5000 })
    stop()
  })

  it('the README handler pays one order per matching event', async () => {
    const [asset, myMerchantAddress] = [XLM, shop]
    const orders = [{ id: 1, amount: 5n }, { id: 2, amount: 5n }, { id: 3, amount: 5n }]
    const findOpenOrder = (amount: bigint) => orders.find((o) => o.amount === amount && !marked.includes(o.id))
    const marked: number[] = []
    const markOrderPaid = (o: { id: number }, _txHash: string) => { marked.push(o.id) }
    const seenEvents = new Set<string>()
    const onEvent: WatchOptions['onEvent'] = (e) => {
      if (e.type !== 'payment.authorized' && e.type !== 'payment.paid') return
      const payee = e.type === 'payment.paid' ? e.recipient : e.merchant
      if (payee !== myMerchantAddress || e.token !== asset) return
      if (seenEvents.has(e.id)) return
      const order = findOpenOrder(e.amount)
      if (!order) return
      seenEvents.add(e.id)
      markOrderPaid(order, e.txHash)
    }
    for (const e of [...EVENTS, ...EVENTS]) await onEvent(e)
    expect(marked).toEqual([1, 2])
  })
})
