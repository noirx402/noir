/**
 * Minimal endpoint that accepts the relay's POSTs and checks the signature.
 *
 *   NOIR_WEBHOOK_SECRET=<same secret> MERCHANT=G... npx tsx examples/webhook-receiver.ts   # listens on :8787
 *
 * An event says that a payment happened, not that it was yours. Before marking
 * an order paid, check the payee, the token, the exact amount and the event id.
 */
import { createServer } from 'node:http'
import { verifyWebhookSignature, SIGNATURE_HEADER } from '../src/index.js'

const XLM_SAC_TESTNET = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const { NOIR_WEBHOOK_SECRET: secret, MERCHANT, TOKEN = XLM_SAC_TESTNET } = process.env
if (!secret) { console.error('Set NOIR_WEBHOOK_SECRET'); process.exit(1) }
const seen = new Set<string>() // delivery is at-least-once: dedupe on event.id (use a real store in production)
// Your open orders, by exact price in the token's smallest unit (amounts arrive as decimal strings).
const openOrders = new Map([['25000000', 'order 1001'], ['10000000', 'order 1002']])

type Payment = { type: string; amount: string; token?: string; merchant?: string; recipient?: string; txHash: string }

/** The open order this event pays, if any. */
function orderPaidBy(event: Payment): string | undefined {
  // payment.authorized names the payee `merchant` (collect it with claim); payment.paid names it `recipient`.
  const payee = event.type === 'payment.authorized' ? event.merchant : event.type === 'payment.paid' ? event.recipient : undefined
  if (!MERCHANT || payee !== MERCHANT || event.token !== TOKEN) return undefined
  return openOrders.get(event.amount)
}

createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const body = Buffer.concat(chunks).toString('utf8') // verify the RAW body, before any JSON parsing

  if (!(await verifyWebhookSignature(secret, body, req.headers[SIGNATURE_HEADER.toLowerCase()] as string | undefined))) {
    res.writeHead(401).end('bad signature')
    return
  }
  const { event } = JSON.parse(body)
  if (!seen.has(event.id)) {
    seen.add(event.id)
    console.log(event.type, event)
    const order = orderPaidBy(event)
    if (order) {
      openOrders.delete(event.amount)
      console.log(`paid: ${order} (${event.txHash})`)
    }
  }
  res.writeHead(204).end()
}).listen(8787, () => console.log('Listening on http://localhost:8787'))
