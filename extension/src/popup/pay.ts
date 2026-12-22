/**
 * The Pay tab, the app's "Tap to pay" (frontend/src/screens/MerchantPosScreen.tsx)
 * on payment_escrow:
 *
 *  - Charge: tap one of your cards; its agent pays the amount from the
 *    card's tap balance straight to you.
 *  - Pay by card: tap your card to pay a merchant from its tap balance; the
 *    merchant claims it in their Noir wallet.
 *  - Send to card: tap someone's card and send XLM to its owner.
 *  - QR: a SEP-7 request that watches your account and shows the payment.
 *
 * Plus the claim box for card payments waiting for this wallet.
 */
import { NETWORKS } from '../shared/networks'
import { isAddress, matchIncoming, paymentUri, parsePaymentRequest, parseAmount, spendable, type PaymentRecord, type TapTo } from '../shared/noir'
import { DEFAULT_UNIT, UNITS, amountText, money, type Unit } from '../shared/tokens'
import { busy, h, send } from '../shared/ui'
import { nameOf, noir } from './cards'
import {
  back, btn, chips, confirmStep, copyBtn, ctx, field, input, kv, onLeave, page, pill, qr, receipt, refresh, run, screen, xlm,
} from './kit'
import { scanQr } from './qrscan'
import { readCard } from './reader'
import { balanceOf } from './wallet'

export type PayMode = 'charge' | 'pay' | 'send' | 'qr'
const TESTNET = NETWORKS.TESTNET

const MODES: { label: string; value: PayMode; hint: string }[] = [
  { label: 'Charge', value: 'charge', hint: 'Tap one of your cards: it pays you from its tap balance.' },
  { label: 'Pay by card', value: 'pay', hint: 'Tap your card to pay a merchant from its tap balance, within its limits.' },
  { label: 'Send to card', value: 'send', hint: 'Tap someone’s Noir card to send XLM to its owner’s wallet.' },
  { label: 'QR', value: 'qr', hint: 'Show an XLM payment request any Stellar wallet can scan.' },
]

export async function pay(mode: PayMode = 'charge', prefill: { amount?: string; merchant?: string; unit?: Unit } = {}) {
  if (ctx.s.network !== 'TESTNET') {
    screen({
      tab: 'pay',
      body: [
        h('h1', {}, 'Tap to pay'),
        h('p', { class: 'muted' }, 'Noir’s tap-to-pay contracts run on Stellar Testnet. Switch to Testnet to charge and pay with cards.'),
        btn('Switch to Testnet', 'gold block', async () => { await send({ type: 'setNetwork', network: 'TESTNET' }); await refresh(); void pay(mode, prefill) }),
      ],
    })
    return
  }
  const m = MODES.find((x) => x.value === mode)!
  // Card taps are charged in one token, chosen here; sending and QR requests are XLM.
  const byCard = mode === 'charge' || mode === 'pay'
  let unit: Unit = byCard ? prefill.unit ?? DEFAULT_UNIT : 'XLM'
  const keep = () => ({ amount: amount.value, unit: byCard ? unit : prefill.unit })
  const unitEl = h('span', { class: 'unit' })
  const unitBox = h('div', {})
  const setUnit = (u: Unit) => {
    unit = u
    unitEl.textContent = u
    amount.setAttribute('aria-label', `Amount in ${u}`)
    if (byCard) unitBox.replaceChildren(chips(UNITS.map((x) => ({ label: x, value: x })), u, setUnit).el)
  }
  const amount = input({ class: 'amount-in', inputmode: 'decimal', placeholder: '0.00', value: prefill.amount ?? '' })
  const merchant = input({ placeholder: 'G… address or payment link', 'aria-label': 'Merchant address', value: prefill.merchant ?? '' })
  const err = h('p', { class: 'err', role: 'alert' })
  merchant.addEventListener('input', () => {
    if (!merchant.value.trim().toLowerCase().startsWith('web+stellar:')) return
    const req = parsePaymentRequest(merchant.value)
    if (!req) { err.textContent = 'That payment link isn’t for USDC or XLM on Stellar Testnet.'; return }
    err.textContent = ''
    merchant.value = req.destination
    // The amount only means something in the token the link asks for.
    if (req.amount) { amount.value = req.amount; setUnit(req.unit ?? 'XLM') } else if (req.unit) setUnit(req.unit)
  })
  const scanBtn = btn('Scan QR', 'sm', () => scanQr('pay',
    (r) => void pay('pay', { merchant: r.destination, amount: r.amount ?? amount.value, unit: r.unit ?? (r.amount ? 'XLM' : unit) }),
    () => void pay('pay', { ...keep(), merchant: merchant.value })))
  const modes = chips(MODES.map(({ label, value }) => ({ label, value })), mode, (v) => void pay(v, keep()))

  const go = btn(mode === 'qr' ? 'Show QR' : 'Tap card', 'gold block', () => busy(go, err, async () => {
    if (mode === 'qr') return showRequest(amount.value.trim() ? parseAmount(amount.value) : 0)
    const n = parseAmount(amount.value)
    if (mode === 'charge') return charge(n, unit)
    if (mode === 'send') return sendToCard(n)
    const to = merchant.value.trim()
    if (!isAddress(to)) throw new Error('Enter the merchant’s Stellar address (G…), or scan their QR.')
    if (to === ctx.s.address) throw new Error('That is this wallet’s own address. Use Charge to pay yourself from a card.')
    payByCard(to, n, unit)
  }))
  amount.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click() })

  const claims = h('div', {})
  setUnit(unit)
  screen({
    tab: 'pay',
    body: [
      h('h1', {}, 'Tap to pay'),
      modes.el,
      h('p', { class: 'small muted' }, m.hint),
      field(mode === 'qr' ? 'Amount (optional)' : 'Amount', h('div', { class: 'amount-row' }, amount, unitEl)),
      byCard ? field('Pays in', unitBox, 'The card must hold this token. A card that pays in another one is refused and nothing is charged.') : null,
      mode === 'pay' ? field('Merchant', h('div', { class: 'row', style: 'align-items:center' }, merchant, scanBtn)) : null,
      err, go, claims,
    ],
  })
  amount.focus()
  void claimBox(claims)
}

/** Card payments waiting for this wallet in payment_escrow, one Claim button per token. */
export async function claimBox(el: HTMLElement, onDone: () => void = () => void pay()) {
  let waiting: { unit: Unit; amount: number }[] = []
  try { waiting = await noir().pendingClaims(ctx.s.address!) } catch {
    el.replaceChildren(h('p', { class: 'small muted' }, 'Couldn’t check for card payments to claim.'))
    return
  }
  if (!waiting.length) { el.replaceChildren(); return }
  el.replaceChildren(h('div', { class: 'card' },
    h('p', { class: 'kicker' }, 'Card payments to claim'),
    ...waiting.flatMap(({ unit, amount }) => [
      h('div', { class: 'balance' }, amountText(amount), h('small', {}, unit)),
      btn(`Claim ${unit}`, 'gold block', () => run({
        label: `Claiming ${money(amount, unit)}`, steps: ['Signing payment_escrow.claim', 'Waiting for Stellar to confirm'],
        msg: { type: 'claim', unit }, explorer: TESTNET.explorer, done: onDone,
        receipt: (r) => ({ title: 'Card payments claimed', amount: Number(r.amount ?? amount), unit, direction: 'in', status: 'confirmed', note: 'From payment_escrow', txs: r.hash ? [['Claim', r.hash]] : [] }),
      })),
    ]),
    h('p', { class: 'small muted' }, `Paid to you by tapping a Noir card. It stays in Noir’s escrow until you claim it.${waiting.some((w) => w.unit === 'USDC') ? ' If your wallet doesn’t hold USDC yet, claiming adds it and sets aside 0.5 XLM.' : ''}`)))
}

/** Checks a tapped card is yours and can pay `n` of `unit`; throws the reason it can't. */
async function myCard(deviceHash: string, n: number, unit: Unit, to: TapTo) {
  const own = await noir().ownership(deviceHash, ctx.s.address!)
  if (own.status === 'free') throw new Error('This card isn’t linked to any Noir wallet.')
  if (own.status === 'other') {
    throw new Error('This card belongs to another Noir wallet. Its agent key is on that wallet’s device, so it can’t pay from here. Ask them to pay with their card, or show them a QR.')
  }
  if (!own.active) throw new Error('This card was revoked and can’t pay.')
  const agent = (await noir().policy(deviceHash))?.agent ?? own.agent
  const keys = await send<Record<string, number>>({ type: 'agentKeys' })
  if (!(agent in keys)) throw new Error('This card’s agent key isn’t from this recovery phrase, so it can’t pay from here.')
  const refused = await noir().tapCheck(deviceHash, agent, n, unit, to)
  if (refused) throw new Error(refused)
}

function charge(n: number, unit: Unit) {
  const again = () => void pay('charge', { amount: String(n), unit })
  readCard({
    kicker: 'Charge', title: `Charge ${money(n, unit)}`, hint: `Hold the card to your reader. It is charged in ${unit}.`, onCancel: again,
    accept: async (_uid, deviceHash) => {
      await myCard(deviceHash, n, unit, { kind: 'pay', address: ctx.s.address! })
      await run({
        label: `Charging ${money(n, unit)}`,
        steps: ['The card’s agent signs payment_escrow.pay', 'Waiting for Stellar to confirm'],
        msg: { type: 'charge', deviceHash, amount: n, unit }, explorer: TESTNET.explorer, done: () => void pay('charge', { unit }),
        receipt: (r) => ({
          title: 'Tap payment received', amount: n, unit, direction: 'in', status: 'confirmed',
          counterpartyLabel: 'Card', counterparty: nameOf(deviceHash), note: 'Paid from the card’s tap balance',
          txs: r.hash ? [['Payment', r.hash]] : [],
        }),
      })
    },
  })
}

function payByCard(merchant: string, n: number, unit: Unit) {
  const again = () => void pay('pay', { amount: String(n), merchant, unit })
  readCard({
    kicker: 'Pay by card', title: `Pay ${money(n, unit)}`, hint: `Hold your card to the reader to pay in ${unit}.`, onCancel: again,
    top: [kv([['To', merchant, true]])],
    accept: async (_uid, deviceHash) => {
      await myCard(deviceHash, n, unit, { kind: 'authorize', address: merchant })
      confirmStep({
        title: `Pay ${money(n, unit)} with ${nameOf(deviceHash)}?`,
        body: [
          kv([['To', merchant, true], ['Amount', money(n, unit)], ['From', `${nameOf(deviceHash)} tap balance`], ['Network', 'Stellar Testnet']]),
          'The card’s agent reserves this amount for the merchant in Noir’s escrow. It can’t be taken back; the merchant claims it.',
        ],
        confirm: 'Pay', onCancel: again,
        onConfirm: () => run({
          label: `Paying ${money(n, unit)}`, steps: ['The card’s agent signs payment_escrow.authorize', 'Waiting for Stellar to confirm'],
          msg: { type: 'payWithCard', deviceHash, merchant, amount: n, unit }, explorer: TESTNET.explorer, done: () => void pay('pay', { unit }),
          receipt: (r) => ({
            title: 'Paid by card', amount: n, unit, direction: 'out', status: 'pending', counterpartyLabel: 'To', counterparty: merchant,
            note: `Paid with ${nameOf(deviceHash)}`, txs: r.hash ? [['Authorize', r.hash]] : [],
          }),
        }),
      })
    },
  })
}

function sendToCard(n: number) {
  const again = () => void pay('send', { amount: String(n) })
  readCard({
    kicker: 'Send to card', title: `Send ${xlm(n)}`, hint: 'Hold their card to your reader.', onCancel: again,
    accept: async (_uid, deviceHash) => {
      const to = await noir().cardRecipient(deviceHash, ctx.s.address!)
      const a = await balanceOf(ctx.s.address!, 'TESTNET')
      const max = spendable(a.xlm, a.subentries)
      if (n > max) throw new Error(`You can send at most ${xlm(max, 2)} after the network reserve.`)
      const label = to.mine ? `${nameOf(deviceHash)}’s agent (your card)` : 'Card owner'
      confirmStep({
        title: `Send ${xlm(n)}?`,
        body: [kv([['To', label], ['Address', to.address, true], ['Network', 'Stellar Testnet']]),
          to.mine ? 'This XLM only pays the card’s network fees. To give the card money to spend, add to its tap balance in Cards.' : '', 'Stellar payments are final.'].filter(Boolean),
        confirm: 'Sign & send', onCancel: again,
        onConfirm: () => run({
          label: `Sending ${xlm(n)}`, msg: { type: 'send', destination: to.address, amount: n }, explorer: TESTNET.explorer, done: () => void pay('send'),
          receipt: (r) => ({
            title: 'Sent XLM', amount: n, unit: 'XLM', direction: 'out', status: 'confirmed', counterpartyLabel: 'To', counterparty: to.address,
            note: `Paid by tapping ${to.mine ? nameOf(deviceHash) : 'their card'}`, txs: r.hash ? [['Payment', r.hash]] : [],
          }),
        }),
      })
    },
  })
}

// ── QR request that watches for the payment ─────────────────────────

async function showRequest(n: number) {
  const me = ctx.s.address!
  const net = NETWORKS[ctx.s.network]
  const uri = paymentUri({ destination: me, amount: n ? String(n) : undefined })
  const status = h('span', { class: 'small muted', 'aria-live': 'polite' }, 'Connecting to Stellar…')
  page({
    left: back(() => void pay('qr', { amount: n ? String(n) : '' })),
    body: [
      h('p', { class: 'kicker' }, 'Payment request'),
      h('div', { class: 'qr' }, qr(uri)),
      n ? h('div', { class: 'balance center' }, n.toLocaleString(undefined, { maximumFractionDigits: 7 }), h('small', {}, 'XLM')) : null,
      h('p', { class: 'center' }, h('span', { class: 'spinner sm', 'aria-hidden': 'true' }), ' ', status),
      h('p', { class: 'small muted center' }, 'Scan with Noir or any Stellar wallet.'),
      h('div', { class: 'row' }, copyBtn(uri, 'Copy payment link'), copyBtn(me, 'Copy address')),
      pill(ctx.s.network === 'PUBLIC' ? 'Mainnet' : 'Testnet', ctx.s.network === 'PUBLIC' ? 'warn' : ''),
    ],
  })

  let stopped = false
  onLeave(() => { stopped = true })
  const base = `${net.horizonUrl}/accounts/${me}/payments`
  // Only payments after this moment settle the request.
  let cursor = '0'
  try {
    const r = await fetch(`${base}?order=desc&limit=1`)
    if (r.ok) cursor = ((await r.json()) as { _embedded: { records: PaymentRecord[] } })._embedded.records[0]?.id ?? '0'
  } catch { /* offline: start from the beginning */ }
  const poll = async () => {
    if (stopped) return
    try {
      const r = await fetch(`${base}?order=asc&limit=20&cursor=${cursor}`)
      if (r.ok) {
        status.textContent = 'Waiting for payment…'
        const recs = ((await r.json()) as { _embedded: { records: PaymentRecord[] } })._embedded.records
        const hit = matchIncoming(recs, me, n)
        if (recs.length) cursor = recs[recs.length - 1].id
        if (hit && !stopped) {
          stopped = true
          await refresh()
          receipt({
            title: 'QR payment received', amount: hit.amount, unit: 'XLM', direction: 'in', status: 'confirmed',
            counterpartyLabel: 'From', counterparty: hit.from, note: 'Paid by QR', txs: [['Payment', hit.hash]],
          }, net.explorer, () => void pay('qr'))
          return
        }
      } else if (r.status === 404) {
        status.textContent = 'Waiting for payment… (this account opens with the first one)'
      }
    } catch {
      status.textContent = 'Offline. The payment will still arrive.'
    }
    setTimeout(poll, 3000)
  }
  void poll()
}
