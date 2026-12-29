/**
 * Minimal endpoint that accepts the relay's POSTs and checks the signature.
 *
 *   NOIR_WEBHOOK_SECRET=<same secret> MERCHANT=G... npx tsx examples/webhook-receiver.ts   # listens on :8787
 *
 * An event says that a payment happened, not that it was yours. Before marking
 * an order paid, check the payee, the token, the exact amount and the event id.
 */
import { createServer, type IncomingMessage } from 'node:http'
import { verifyWebhookSignature, SIGNATURE_HEADER } from '../src/index.js'

const XLM_SAC_TESTNET = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const { NOIR_WEBHOOK_SECRET: secret, MERCHANT, TOKEN = XLM_SAC_TESTNET } = process.env
if (!secret) { console.error('Set NOIR_WEBHOOK_SECRET'); process.exit(1) }
if (!MERCHANT) console.warn('MERCHANT is not set: events are logged, but no order is marked paid')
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

const MAX_BODY = 64 * 1024

/** The raw body, or null when it is over MAX_BODY. Throws when the client leaves early. */
async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = []
  let size = 0
  // destroyOnReturn: false keeps the connection open, so a 413 can still be sent.
  for await (const c of req.iterator({ destroyOnReturn: false })) {
    size += (c as Buffer).length
    if (size > MAX_BODY) return null
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

createServer(async (req, res) => {
  try {
    const body = await readBody(req) // verify the RAW body, before any JSON parsing
    if (body === null) {
      res.writeHead(413, { Connection: 'close' }).end('body too large')
      return
    }
    if (!(await verifyWebhookSignature(secret, body, req.headers[SIGNATURE_HEADER.toLowerCase()] as string | undefined))) {
      res.writeHead(401).end('bad signature')
      return
    }
    const { event } = JSON.parse(body)
    if (!seen.has(event.id)) {
      console.log(event.type, event)
      const order = orderPaidBy(event)
      if (order) {
        openOrders.delete(event.amount)
        console.log(`paid: ${order} (${event.txHash})`)
      }
      seen.add(event.id) // last, so an event that failed above is handled when it is sent again
    }
    res.writeHead(204).end()
  } catch (e) {
    console.error('request failed:', e instanceof Error ? e.message : e)
    if (res.headersSent || res.destroyed) res.destroy()
    else res.writeHead(500).end() // the sender tries again
  }
}).listen(8787, () => console.log('Listening on http://localhost:8787'))
