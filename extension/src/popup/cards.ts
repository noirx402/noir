/**
 * Cards and Agents tabs: link a tag, add to and withdraw its tap balance
 * (payment_escrow, in the card's own token), add XLM for its agent's network
 * fees, edit its limits, unlink. Reads go straight to Soroban from
 * here; every write is signed in the service worker.
 */
import { NETWORKS } from '../shared/networks'
import {
  Noir, TRUSTLINE_XLM, fromStroops, parseAmount, spendable, toAmount, type CardSummary,
} from '../shared/noir'
import type { UiMessage } from '../shared/protocol'
import { CARD_LIMITS, DEFAULT_UNIT, UNITS, USDC_FAUCET, amountText, limitText, money, tokenInfo, type Unit } from '../shared/tokens'
import { busy, h, send, short } from '../shared/ui'
import {
  back, btn, chips, confirmStep, copyBtn, ctx, explorerLink, field, input, kv, page, pill, refresh, run, screen, spacer, when, xlm,
} from './kit'
import { readCard } from './reader'
import { balanceOf } from './wallet'

const TESTNET = NETWORKS.TESTNET
const LABELS = ['My Wallet Card', 'Daily Carry', 'Home Key']
const PER_PAYMENT: Record<Unit, number[]> = { USDC: [10, 25, 50, 100, 250, 0], XLM: [25, 50, 100, 250, 1_000, 0] }
const DAILY: Record<Unit, number[]> = { USDC: [50, 100, 200, 500, 1_000, 0], XLM: [100, 500, 1_000, 5_000, 0] }
const EXPIRY = [{ label: 'Never', value: 0 }, { label: '7 days', value: 7 }, { label: '30 days', value: 30 }, { label: '90 days', value: 90 }]

export const noir = () => new Noir('TESTNET')
export const nameOf = (hash: string) => ctx.s.cardLabels[hash] ?? `Card ${hash.slice(0, 6).toUpperCase()}`
const agentKeys = () => send<Record<string, number>>({ type: 'agentKeys' }).catch(() => ({} as Record<string, number>))

function statusOf(c: CardSummary): { text: string; tone: '' | 'ok' | 'warn' | 'bad' } {
  if (!c.active) return { text: 'Revoked', tone: 'bad' }
  if (!c.policy) return { text: c.agent ? 'Frozen' : 'No agent', tone: 'warn' }
  if (c.policy.expiresAt && c.policy.expiresAt < new Date()) return { text: 'Expired', tone: 'warn' }
  return { text: 'Active', tone: 'ok' }
}
// Limits are in the policy's own token, which a funded card may not match (cardWarning says so).
const capText = (c: CardSummary) => limitText(c.policy?.maxAmount, c.policy?.asset, 'per payment', 'No limit')
const dailyText = (c: CardSummary) => limitText(c.policy?.periodCap, c.policy?.asset, 'a day', 'No limit')
const balanceText = (c: CardSummary) => money(c.escrowMine ? fromStroops(c.escrow) : 0, c.token.label)
function cardWarning(c: CardSummary): string | null {
  if (!c.escrowMine) return 'This tag still holds a tap balance from its previous owner. Only they can take it out, and the card can’t be used until they do.'
  if (c.policy && c.policy.asset !== c.token.contract) return `This card holds ${c.token.label} but its limits are set in ${tokenInfo(c.policy.asset).label}, so taps are refused. Edit its limits to fix it.`
  if (c.active && !c.policy) return 'No limits are set, so this card can’t pay. Set its limits to turn it on.'
  return null
}
const expiryText = (c: CardSummary) => !c.policy ? 'Not set' : c.policy.expiresAt ? when(c.policy.expiresAt) : 'Never'

function testnetOnly(tab: 'cards' | 'agents'): boolean {
  if (ctx.s.network === 'TESTNET') return false
  screen({
    tab,
    body: [
      h('h1', {}, tab === 'cards' ? 'Noir cards' : 'Agents'),
      h('p', { class: 'muted' }, 'Noir’s card contracts run on Stellar Testnet. Switch to Testnet to link cards and manage their agents.'),
      btn('Switch to Testnet', 'gold block', async () => { await send({ type: 'setNetwork', network: 'TESTNET' }); await refresh(); void (tab === 'cards' ? cards() : agents()) }),
    ],
  })
  return true
}

/** One row per card. A card that can't be read says so on its own row instead of hiding the rest. */
async function loadCards(list: HTMLElement, row: (c: CardSummary) => HTMLElement, open: (hash: string) => void, empty: string): Promise<number> {
  try {
    const n = noir()
    const hashes = await n.client.listDevices(ctx.s.address!)
    const rows = await Promise.all(hashes.map((hash) => n.card(hash, ctx.s.address!).then(row, () =>
      tapRow(() => open(hash), h('div', { class: 'grow' }, h('div', {}, nameOf(hash)), h('div', { class: 'small muted' }, 'Couldn’t read this card’s balance and limits. Open it to try again.'))))))
    list.replaceChildren(...(rows.length ? rows : [h('li', {}, h('span', { class: 'muted small' }, empty))]))
    return rows.length
  } catch {
    list.replaceChildren(h('li', {}, h('span', { class: 'muted small' }, 'Couldn’t reach Stellar to load your cards.')))
    return -1
  }
}

const tapRow = (open: () => void, ...kids: (Node | null)[]) =>
  h('li', { class: 'tap', tabindex: '0', role: 'button', onclick: open, onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') open() } }, ...kids)

// ── Cards ───────────────────────────────────────────────────────────

export async function cards() {
  if (testnetOnly('cards')) return
  const list = h('ul', { class: 'list' }, h('li', {}, h('span', { class: 'muted small' }, 'Loading cards…')))
  screen({
    tab: 'cards',
    body: [
      h('div', { class: 'section-head' }, h('h1', {}, 'Noir cards'), btn('Link a card', 'gold sm', () => linkName())),
      h('p', { class: 'small muted' }, 'NFC cards linked to this wallet, read from Noir’s contracts. Cards linked on your phone show up here too.'),
      list,
    ],
  })
  await loadCards(list, (c) => {
    const st = statusOf(c)
    return tapRow(() => cardDetail(c.deviceHash),
      h('div', { class: 'grow' },
        h('div', {}, nameOf(c.deviceHash)),
        h('div', { class: 'small muted' }, c.policy ? `${balanceText(c)} · ${capText(c)}` : balanceText(c))),
      pill(st.text, st.tone))
  }, (hash) => void cardDetail(hash), 'No cards linked yet.')
}

export async function cardDetail(deviceHash: string) {
  page({ left: back(cards), body: [h('p', { class: 'muted small' }, 'Loading…')] })
  let c: CardSummary
  try {
    c = await noir().card(deviceHash, ctx.s.address!)
  } catch {
    page({ left: back(cards), body: [h('p', { class: 'err' }, 'Couldn’t reach Stellar to load this card.')] })
    return
  }
  const st = statusOf(c)
  const { token } = c
  const escrow = c.escrowMine ? fromStroops(c.escrow) : 0
  const warning = cardWarning(c)
  const reopen = () => void cardDetail(deviceHash)
  const heldHere = !!c.agent && c.agent in (await agentKeys())
  const leftToday = h('p', { class: 'small muted' })
  if (c.policy && c.policy.periodCap > 0n && c.agent) {
    void noir().leftToday(deviceHash, c.agent).then((l) => {
      if (l) leftToday.textContent = `${money(l.amount, tokenInfo(c.policy!.asset).label)} left today · resets ${when(l.resetsAt)}`
    }, () => { leftToday.textContent = 'Couldn’t read what’s left today.' })
  }

  page({
    left: back(cards),
    body: [
      h('div', { class: 'section-head' }, h('h1', {}, nameOf(deviceHash)), btn('Rename', 'sm', () => rename(deviceHash))),
      h('div', {}, pill(st.text, st.tone)),
      warning ? h('p', { class: 'warning' }, warning) : null,
      h('div', { class: 'card' }, h('p', { class: 'kicker' }, 'Tap balance'),
        h('div', { class: 'balance' }, amountText(escrow), h('small', {}, token.label)),
        h('p', { class: 'small muted' }, `What this card can spend by tapping, in ${token.label}, within its limits.`)),
      h('div', { class: 'row' },
        btn(`Add ${token.label}`, 'gold', () => amountStep({
          title: `Add ${token.label} to the tap balance`, caption: `Moves ${token.label} from your wallet to this card, ready to spend by tapping. You can withdraw it any time.`,
          confirm: `Add ${token.label}`, unit: token.label, from: 'wallet', needsUsdc: token.unit === 'USDC',
          msg: (n) => ({ type: 'fundEscrow', deviceHash, amount: n, token: token.contract }), onBack: reopen,
        }), c.active && c.escrowMine && token.unit ? {} : { disabled: '' }),
        btn('Withdraw', '', () => amountStep({
          title: `Withdraw ${token.label}`, caption: `Up to ${money(escrow, token.label)} goes back to your wallet.`, confirm: 'Withdraw', unit: token.label, max: escrow,
          msg: (n) => ({ type: 'withdrawEscrow', deviceHash, amount: n, token: token.contract }), onBack: reopen,
        }), escrow > 0 ? {} : { disabled: '' })),
      kv([
        ['Pays in', token.label],
        ['Per payment', capText(c)],
        ['Daily limit', dailyText(c)],
        ['Expires', expiryText(c)],
        ['Agent', c.agent ? short(c.agent) : '—', true],
        ['Linked', c.createdAt ? when(c.createdAt) : '—'],
        ['Device hash', deviceHash, true],
      ]),
      leftToday,
      c.agent ? btn('Limits and network fees', 'block', () => agentDetail(deviceHash)) : null,
      c.policy && c.active ? btn('Freeze card', 'danger block', () => confirmStep({
        title: 'Freeze this card?',
        body: ['Its agent is revoked on-chain, so the next tap is refused. The tap balance stays put. Set limits again to unfreeze.'],
        confirm: 'Freeze', danger: true, onCancel: () => void cardDetail(deviceHash),
        onConfirm: () => run({ label: 'Freezing the card', msg: { type: 'freezeCard', deviceHash }, explorer: TESTNET.explorer, done: () => void cardDetail(deviceHash) }),
      })) : null,
      c.agent && !heldHere ? h('p', { class: 'small muted' }, 'This card’s agent key isn’t from this recovery phrase, so its agent wallet can’t be swept from here.') : null,
      spacer(),
      btn('Unlink card', 'danger block', () => confirmStep({
        title: 'Unlink this card?',
        body: [
          'Noir revokes the card’s agent, returns its whole tap balance and the agent’s XLM to your wallet, then removes the card from the device registry. If a step fails nothing is lost, and unlinking again finishes the job.',
          escrow > 0 ? h('p', { class: 'warning' }, `${money(escrow, token.label)} comes back to your wallet.`) : '',
          'The card stops paying straight away. You can link it again later.',
        ],
        confirm: 'Unlink', danger: true,
        onCancel: () => cardDetail(deviceHash),
        onConfirm: () => run({
          label: 'Unlinking card',
          steps: ['Turning the card off', `Returning its ${token.label}`, 'Returning the agent’s XLM', 'Removing the card from the registry'],
          msg: { type: 'unlinkCard', deviceHash }, explorer: TESTNET.explorer,
          done: async () => { await refresh(); void cards() },
        }),
      })),
    ],
  })
}

function rename(deviceHash: string) {
  const name = input({ value: nameOf(deviceHash), maxlength: '32', 'aria-label': 'Card name' })
  const err = h('p', { class: 'err', role: 'alert' })
  const save = btn('Save', 'gold', () => busy(save, err, async () => {
    await send({ type: 'setCardLabel', deviceHash, label: name.value })
    await refresh()
    void cardDetail(deviceHash)
  }))
  page({
    left: back(() => cardDetail(deviceHash)),
    body: [h('h1', {}, 'Rename card'), field('Name', name, 'Only stored in this browser. The chain knows cards by their hash.'), err],
    foot: [btn('Cancel', '', () => cardDetail(deviceHash)), save],
  })
  name.select()
}

/** What the wallet can put on a card in `unit`: null when it has no trustline for USDC. */
async function walletHas(usdc: boolean): Promise<number | null> {
  if (usdc) return noir().available(ctx.s.address!, 'USDC')
  const a = await balanceOf(ctx.s.address!, 'TESTNET')
  return spendable(a.xlm, a.subentries)
}

/** Asks for an amount of `unit` and runs `msg`. `from: 'wallet'` caps it at what the wallet holds of it. */
export function amountStep(o: {
  title: string; caption: string; confirm: string; unit: string; max?: number; from?: 'wallet'; needsUsdc?: boolean
  hint?: Promise<string>; msg: (n: number) => UiMessage; onBack: () => void
}) {
  const amount = input({ inputmode: 'decimal', placeholder: '0.00', 'aria-label': `Amount in ${o.unit}` })
  const avail = h('p', { class: 'small muted' }, o.max != null ? `${money(o.max, o.unit)} available` : 'Checking your balance…')
  const missing = h('div', { style: 'display:flex;flex-direction:column;align-items:flex-start;gap:10px' })
  const err = h('p', { class: 'err', role: 'alert' })
  const faucet = () => h('a', { class: 'btn sm', href: USDC_FAUCET, target: '_blank', rel: 'noopener' }, 'Get test USDC')
  // The service worker re-checks the balance, so an unreadable one doesn't block here.
  const maxP = o.from === 'wallet'
    ? walletHas(!!o.needsUsdc).then((m) => {
      if (m === null) {
        avail.textContent = 'Your wallet doesn’t hold USDC yet.'
        missing.replaceChildren(h('p', { class: 'warning' }, `This card spends USDC. Add USDC to your wallet first (it sets aside ${TRUSTLINE_XLM} XLM), then get some from Circle’s faucet or swap XLM in the Noir app.`),
          h('div', { class: 'row' }, btn('Add USDC to wallet', 'sm', () => void run({ label: 'Adding USDC to your wallet', msg: { type: 'addUsdc' }, explorer: TESTNET.explorer, done: () => amountStep(o) })), faucet()))
        return 0
      }
      avail.textContent = o.needsUsdc ? `${money(m, 'USDC')} in your wallet` : `${xlm(m, 2)} available in your wallet after the network reserve`
      if (o.needsUsdc && m <= 0) missing.replaceChildren(h('p', { class: 'warning' }, 'Your wallet has no USDC. Get some from Circle’s faucet, or swap XLM in the Noir app.'), faucet())
      return m
    }, () => { avail.textContent = 'Couldn’t check your balance.'; return Infinity })
    : Promise.resolve(o.max ?? 0)
  const maxBtn = btn('Max', 'sm', async () => { const m = await maxP; if (m > 0 && m < Infinity) amount.value = toAmount(Math.floor(m * 1e7) / 1e7) })
  const go = btn(o.confirm, 'gold', () => busy(go, err, async () => {
    const n = parseAmount(amount.value)
    const max = await maxP
    if (n > max) throw new Error(max > 0 ? `Only ${money(max, o.unit)} is available.` : `You have no ${o.unit} available.`)
    await run({ label: o.title, msg: o.msg(n), explorer: TESTNET.explorer, done: o.onBack })
  }))
  amount.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click() })
  const hint = h('p', { class: 'small muted' })
  void o.hint?.then((t) => { hint.textContent = t })
  page({
    left: back(o.onBack),
    body: [h('h1', {}, o.title), h('p', { class: 'muted' }, o.caption), hint,
      field(`Amount in ${o.unit}`, h('div', { class: 'row', style: 'align-items:center' }, amount, maxBtn), avail), missing, err],
    foot: [btn('Cancel', '', o.onBack), go],
  })
  amount.focus()
}

// ── Link a card ─────────────────────────────────────────────────────

export function linkName() {
  const custom = input({ placeholder: 'Or type a name', maxlength: '32', 'aria-label': 'Custom card name' })
  const pick = chips(LABELS.map((l) => ({ label: l, value: l })), LABELS[0], () => { custom.value = '' })
  const next = btn('Next', 'gold', () => linkUid(custom.value.trim() || pick.get()))
  custom.addEventListener('keydown', (e) => { if (e.key === 'Enter') next.click() })
  page({
    left: back(cards),
    body: [
      h('p', { class: 'kicker' }, 'Link a card · 1 of 3'),
      h('h1', {}, 'Name this card'),
      h('p', { class: 'muted' }, 'Linking registers an NTAG213 card to this wallet on Stellar and gives it its own payment agent with spending limits, the same way the Noir app does.'),
      field('Name', pick.el), custom,
    ],
    foot: [btn('Cancel', '', cards), next],
  })
}

function linkUid(label: string) {
  readCard({
    kicker: 'Link a card · 2 of 3',
    title: 'Tap the card',
    hint: 'Hold the NTAG213 card to your reader.',
    onCancel: linkName,
    accept: async (_uid, deviceHash) => {
      const own = await noir().ownership(deviceHash, ctx.s.address!)
      if (own.status === 'other') throw new Error(`This card is already linked to another wallet (${short(own.owner)}). Only that wallet can unlink it.`)
      if (own.status === 'mine' && !own.active) throw new Error('This card was revoked. Unlink it from its card page before linking it again.')
      if (own.status === 'mine' && (await noir().policy(deviceHash))) {
        confirmStep({
          title: 'Already linked', body: [`This card is already linked to this wallet as ${nameOf(deviceHash)}.`],
          confirm: 'Open card', onConfirm: () => cardDetail(deviceHash), onCancel: () => linkUid(label),
        })
        return
      }
      linkPolicy(label, deviceHash)
    },
  })
}

/**
 * Token, limits and expiry, with a sentence saying what is about to be signed.
 * `switchable` is false for a card whose tap balance ties it to its token.
 */
function limitsForm(o: { unit: Unit; perPayment: number; daily: number; days: number; switchable: boolean }) {
  const box = h('div', { style: 'display:flex;flex-direction:column;gap:16px' })
  const summary = h('p', { class: 'warning' })
  let unit = o.unit
  let v = { perPayment: o.perPayment, daily: o.daily, days: o.days }
  const get = () => ({ unit, perPayment: tapCap(v.perPayment, v.daily), daily: v.daily, days: v.days })
  const say = () => {
    const p = get()
    const most = [p.perPayment ? `up to ${money(p.perPayment, unit)} per payment` : 'any amount per payment', p.daily ? `${money(p.daily, unit)} a day` : 'no daily limit'].join(' and ')
    summary.textContent = `This card pays in ${unit}: ${most}, ${p.days ? `for ${p.days} days` : 'with no end date'}.${p.daily ? '' : ' If it is lost, someone could spend its whole tap balance.'}`
    summary.className = p.daily ? 'small muted' : 'warning'
  }
  const options = (base: number[], now: number) => [...new Set([...base.filter(Boolean), ...(now ? [now] : [])])].sort((a, b) => a - b).concat(0)
    .map((n) => ({ label: n ? money(n, unit) : 'No limit', value: n }))
  const draw = () => {
    const set = (k: keyof typeof v) => (n: number) => { v = { ...v, [k]: n }; say() }
    const days = EXPIRY.some((e) => e.value === v.days) ? EXPIRY : [...EXPIRY, { label: `${v.days} days`, value: v.days }]
    box.replaceChildren(
      field('Pays in', o.switchable
        ? chips(UNITS.map((u) => ({ label: u, value: u })), unit, (u) => {
          unit = u
          v = { ...v, perPayment: CARD_LIMITS[u].perPayment, daily: CARD_LIMITS[u].daily }
          draw()
        }).el
        : h('p', {}, unit), o.switchable ? 'USDC keeps a steady dollar value. The tap balance and the limits are both in this token.' : 'Withdraw the tap balance to switch this card to another token.'),
      field('Per payment', chips(options(PER_PAYMENT[unit], v.perPayment), v.perPayment, set('perPayment')).el),
      field('Per day', chips(options(DAILY[unit], v.daily), v.daily, set('daily')).el, 'Most the card can pay in 24 hours, so a lost card can’t lose more. A per-payment limit above it is lowered to match.'),
      field('Expires', chips(days, v.days, set('days')).el))
    say()
  }
  draw()
  return { box, summary, get }
}

function linkPolicy(label: string, deviceHash: string) {
  const form = limitsForm({ unit: DEFAULT_UNIT, ...CARD_LIMITS[DEFAULT_UNIT], days: 0, switchable: true })
  const link = () => {
    const p = form.get()
    void run({
      label: `Linking ${label}`,
      steps: ['Picking a fresh agent key from your phrase', 'Registering the card (device_registry)', `Setting its ${p.unit} limits (agent_registry)`],
      msg: { type: 'linkCard', deviceHash, label, unit: p.unit, perPayment: p.perPayment, expiryDays: p.days, daily: p.daily },
      explorer: TESTNET.explorer,
      done: async () => { await refresh(); void cardDetail(deviceHash) },
    })
  }
  page({
    left: back(() => linkUid(label)),
    body: [
      h('p', { class: 'kicker' }, 'Link a card · 3 of 3'),
      h('h1', {}, 'Card limits'),
      h('p', { class: 'muted' }, 'The card can only pay within these limits, enforced by Stellar. You can change them later.'),
      form.box, form.summary,
      kv([['Card', label], ['Device hash', `${deviceHash.slice(0, 16)}…`, true], ['Network', 'Stellar Testnet']]),
      h('p', { class: 'small muted' }, 'Two transactions: register the card, then set its limits. Your wallet pays their network fees in XLM.'),
    ],
    foot: [btn('Cancel', '', cards), btn('Link card', 'gold', link)],
  })
}

/** register_agent refuses a per-payment limit above the daily one, so a smaller daily limit lowers it. */
const tapCap = (perPayment: number, daily: number) => (daily > 0 && (perPayment === 0 || perPayment > daily) ? daily : perPayment)

// ── Agents ──────────────────────────────────────────────────────────

export async function agents() {
  if (testnetOnly('agents')) return
  const list = h('ul', { class: 'list' }, h('li', {}, h('span', { class: 'muted small' }, 'Loading agents…')))
  screen({
    tab: 'agents',
    body: [
      h('h1', {}, 'Agents'),
      h('p', { class: 'small muted' }, 'Each card has its own payment agent: a key from your recovery phrase that may pay only within the limits you set. Its own XLM only pays network fees.'),
      list,
    ],
  })
  const rows = await loadCards(list, (c) => {
    const st = statusOf(c)
    const bal = h('span', {}, '…')
    if (c.agent) void balanceOf(c.agent, 'TESTNET').then((a) => { bal.textContent = a.exists ? xlm(a.xlm, 2) : 'not opened' }, () => { bal.textContent = '—' })
    return tapRow(() => agentDetail(c.deviceHash),
      h('div', { class: 'grow' },
        h('div', {}, nameOf(c.deviceHash), ' ', h('span', { class: 'mono small muted' }, c.agent ? short(c.agent) : '')),
        h('div', { class: 'small muted' }, capText(c), ' · for fees: ', bal)),
      pill(st.text, st.tone))
  }, (hash) => void agentDetail(hash), 'No agents yet. Link a card to create one.')
  if (rows === 0) list.append(h('li', {}, btn('Link a card', 'gold sm', () => linkName())))
}

export async function agentDetail(deviceHash: string) {
  page({ left: back(agents), body: [h('p', { class: 'muted small' }, 'Loading…')] })
  let c: CardSummary
  try {
    c = await noir().card(deviceHash, ctx.s.address!)
  } catch {
    page({ left: back(agents), body: [h('p', { class: 'err' }, 'Couldn’t reach Stellar to load this agent.')] })
    return
  }
  const st = statusOf(c)
  const [acct, keys] = await Promise.all([c.agent ? balanceOf(c.agent, 'TESTNET').catch(() => null) : null, agentKeys()])
  const index = keys[c.agent]
  const self = () => agentDetail(deviceHash)
  const warning = cardWarning(c)
  const fee = feeHint(c)
  const feeLine = h('p', { class: 'small muted' }, 'Checking the next payment’s network fee…')
  void fee.then((t) => { feeLine.textContent = t })
  page({
    left: back(agents),
    body: [
      h('p', { class: 'kicker' }, `Agent for ${nameOf(deviceHash)}`),
      h('div', { class: 'balance' }, acct ? amountText(acct.xlm, 2) : '—', h('small', {}, 'XLM for network fees')),
      h('p', { class: 'small muted' }, !acct ? 'Couldn’t read the agent’s balance.' : acct.exists
        ? 'In the agent’s own account. It only pays Stellar’s network fees; taps spend the tap balance.'
        : 'The agent’s account isn’t open yet. On Testnet, Friendbot opens it with free XLM at the first payment, or you can add XLM now.'),
      feeLine,
      warning ? h('p', { class: 'warning' }, warning) : null,
      h('div', {}, pill(st.text, st.tone)),
      kv([
        ['Address', c.agent || '—', true],
        ['Per payment', capText(c)],
        ['Daily limit', dailyText(c)],
        ['Expires', expiryText(c)],
        ['Tap balance', balanceText(c)],
        ['Key', index ? `From this phrase (m/44'/148'/0'/${index}')` : 'Not from this phrase'],
      ]),
      c.agent ? h('div', { class: 'row' }, copyBtn(c.agent, 'Copy address'), explorerLink(TESTNET.explorer, `account/${c.agent}`, 'Explorer')) : null,
      h('div', { class: 'row' },
        btn('Add XLM for fees', '', () => amountStep({
          title: 'Add XLM for network fees', caption: `Sends XLM from your wallet to the agent’s own account. It only pays network fees. To give the card money to spend, add ${c.token.label} to its tap balance.`,
          confirm: 'Add XLM', unit: 'XLM', from: 'wallet', hint: fee,
          msg: (n) => ({ type: 'topUpAgent', deviceHash, agent: c.agent, amount: n }), onBack: self,
        }), c.agent && c.active ? {} : { disabled: '' }),
        btn(c.policy ? 'Edit limits' : 'Set limits', 'gold', () => editPolicy(c), c.active ? {} : { disabled: '' })),
      btn('Open card', 'block', () => cardDetail(deviceHash)),
    ],
  })
}

/** What the agent needs for the card's next payment, simulated on Stellar when the card can pay. */
async function feeHint(c: CardSummary): Promise<string> {
  const usual = 'Network fees change a lot, and a first payment costs the most. The exact amount shows here once the card has a tap balance and limits.'
  if (!c.agent || !c.policy || c.escrow <= 0n || c.policy.asset !== c.token.contract) return usual
  try {
    // One unit is within any limit and balance, and costs the same to run as a real payment.
    const fee = await noir().tapFee(c.deviceHash, c.agent, 1e-7, c.token)
    return `Right now a payment needs up to ${amountText(Math.ceil(fee * 100) / 100, 2)} XLM available for its network fee, the most for a merchant paid for the first time. Stellar gives back what it doesn’t use.`
  } catch { return usual }
}

function editPolicy(c: CardSummary) {
  const unit = c.token.unit
  const done = () => void agentDetail(c.deviceHash)
  if (!unit) {
    page({ left: back(done), body: [h('h1', {}, 'Card limits'), h('p', { class: 'muted' }, `This card spends ${c.token.label}, a token Noir doesn’t know here. Change its limits in the Noir app.`)] })
    return
  }
  // Numbers set in another token mean nothing in this one, so then start from the defaults.
  const p = c.policy?.asset === c.token.contract ? c.policy : null
  const form = limitsForm({
    unit, switchable: c.escrow === 0n,
    perPayment: p ? fromStroops(p.maxAmount) : CARD_LIMITS[unit].perPayment,
    daily: p ? (p.periodCap === 0n ? 0 : fromStroops(p.periodCap)) : CARD_LIMITS[unit].daily,
    days: p?.expiresAt ? Math.max(1, Math.round((p.expiresAt.getTime() - Date.now()) / 86_400_000)) : 0,
  })
  page({
    left: back(done),
    body: [
      h('h1', {}, 'Card limits'),
      h('p', { class: 'muted' }, c.policy
        ? 'Noir turns the current limits off, then saves the new ones. That takes two transactions. Expiry counts from now.'
        : 'Setting limits turns the card on. Expiry counts from now.'),
      form.box, form.summary,
    ],
    foot: [btn('Cancel', '', done), btn(c.policy ? 'Save limits' : 'Turn on with these limits', 'gold', () => {
      const v = form.get()
      void run({
        label: 'Updating the limits',
        steps: c.policy ? ['Turning the old limits off', 'Saving the new limits'] : ['Saving the new limits'],
        msg: { type: 'setPolicy', deviceHash: c.deviceHash, agent: c.agent, unit: v.unit, perPayment: v.perPayment, expiryDays: v.days, daily: v.daily },
        explorer: TESTNET.explorer, done,
      })
    })],
  })
}
