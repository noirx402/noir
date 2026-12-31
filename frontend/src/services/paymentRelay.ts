/**
 * Tap payments through the owner's phone (issues #C, #E, #F, #G and
 * Sensitive 2). Noir never signs for a card:
 *
 *  merchant phone: reads the card, signs a payment request with its own
 *    wallet key, posts it to the relay, waits for the result.
 *  owner's phone: polls the relay for its cards' requests, checks the
 *    merchant's signature, expiry and nonce, the card's NTAG 424 tap proof
 *    when it has one, and the on-chain policy. At or under the card's
 *    auto-approve amount it pays straight away; above it the owner confirms.
 *    The card's agent key signs payment_escrow.authorize here, on this phone.
 *
 * The relay (sdk/noir-api) only stores and forwards.
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Keypair } from '@stellar/stellar-sdk'
import {
  createPaymentRequest, signPaymentRequest, verifyPaymentRequest, decidePaymentRequest, relayAuthHeaders, verifySun, parseSunUrl, paymentRequestBytes,
  type SignedPaymentRequest, type NoirAgentPolicy, type PaymentDecision, type SunKeys,
} from '@noirx402/agent-sdk'
import { AppConfig, Config } from '@/constants/config'
import { secureGetItem, secureSetItem, secureDeleteItem } from '@/services/secureStorage'
import { cardPins, openPin, pinRefusalText, sealPin, type PinStatus, type PinCheck, type SealedPin } from '@/lib/cardPin'

/** Each card's PIN record, only on its owner's phone (lib/cardPin.ts). */
const pinKey = (hash: string) => `noir.cardPin.${hash}`
export const cardPin = cardPins({
  get: (hash) => secureGetItem(pinKey(hash)),
  set: (hash, value) => secureSetItem(pinKey(hash), value),
  remove: (hash) => secureDeleteItem(pinKey(hash)),
})

export const STROOPS = 10_000_000n
/** Default auto-approve amount for a card: small taps go through without a prompt. */
export const DEFAULT_AUTO_APPROVE_STROOPS = 5n * STROOPS

export type RelayStatus = 'pending' | 'paid' | 'declined' | 'expired'

export const relayConfigured = () => !!AppConfig.relayUrl

async function relayFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!AppConfig.relayUrl) throw new Error('No payment relay is set up for this app (EXPO_PUBLIC_RELAY_URL).')
  const res = await fetch(`${AppConfig.relayUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(body?.error?.message ?? `Relay answered ${res.status}`), { status: res.status })
  return body as T
}

// ── Merchant side ───────────────────────────────────────────────────────────

/**
 * Ask the card's owner to pay. Signed with the merchant's own wallet key,
 * which is also the payee, so nobody can redirect the payment.
 */
export async function requestPayment(p: {
  merchantSecret: string; deviceHash: string; amountStroops: bigint; asset: string; label?: string
  sun?: { picc: string; cmac: string }
  /** The PIN the cardholder typed, sealed here to the card's agent key (from agent_registry) for this request only. */
  pin?: { value: string; agentPublicKey: string }
}): Promise<{ id: string; signed: SignedPaymentRequest }> {
  const merchant = Keypair.fromSecret(p.merchantSecret).publicKey()
  const request = createPaymentRequest({
    network: Config.networkPassphrase, deviceHash: p.deviceHash, merchant, asset: p.asset, amount: p.amountStroops,
    label: p.label, sun: p.sun,
  })
  const signed = signPaymentRequest(request, p.merchantSecret)
  const pin = p.pin ? sealPin(p.pin.value, p.pin.agentPublicKey, paymentRequestBytes(request)) : undefined
  const { id } = await relayFetch<{ id: string }>('/v1/relay/requests', { method: 'POST', body: JSON.stringify(pin ? { ...signed, pin } : signed) })
  return { id, signed }
}

/** Waits until the owner pays or declines, or the request expires. */
export async function waitForPayment(id: string, opts: { pollMs?: number; signal?: { cancelled: boolean } } = {}): Promise<{
  status: Exclude<RelayStatus, 'pending'>; txHash?: string; reason?: string
}> {
  for (;;) {
    if (opts.signal?.cancelled) return { status: 'declined', reason: 'Cancelled' }
    const s = await relayFetch<{ status: RelayStatus; txHash?: string; reason?: string }>(`/v1/relay/requests/${id}`)
    if (s.status !== 'pending') return s as never
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 1500))
  }
}

// ── Owner side: per-card settings ───────────────────────────────────────────

const autoKey = (hash: string) => `noir.autoApprove.${hash}`
const sunKey = (hash: string) => `x402.sun.${hash}`
const SEEN_KEY = 'noir.relay.seenNonces'
const PAYEES_KEY = 'noir.relay.knownPayees'
const PAYEES_MAX = 200

/**
 * Payees the owner has approved by hand before. Anyone can ask a card for
 * money and call themselves anything: the shop name in a request is typed by
 * the requester and proves nothing. So a request is never paid without
 * asking unless its payee address is one the owner already approved.
 */
export async function knownPayees(): Promise<string[]> {
  try { return JSON.parse((await AsyncStorage.getItem(PAYEES_KEY)) ?? '[]') } catch { return [] }
}
export async function isKnownPayee(address: string): Promise<boolean> {
  return (await knownPayees()).includes(address)
}
export async function rememberPayee(address: string): Promise<void> {
  const list = (await knownPayees()).filter((a) => a !== address)
  list.push(address)
  await AsyncStorage.setItem(PAYEES_KEY, JSON.stringify(list.slice(-PAYEES_MAX)))
}
export async function forgetPayee(address: string): Promise<void> {
  await AsyncStorage.setItem(PAYEES_KEY, JSON.stringify((await knownPayees()).filter((a) => a !== address)))
}
const SEEN_MAX = 500

export async function getAutoApprove(hash: string): Promise<bigint> {
  const v = await AsyncStorage.getItem(autoKey(hash))
  return v === null ? DEFAULT_AUTO_APPROVE_STROOPS : BigInt(v)
}
export async function setAutoApprove(hash: string, stroops: bigint): Promise<void> {
  await AsyncStorage.setItem(autoKey(hash), stroops.toString())
}

/** NTAG 424 DNA keys for a card, kept only on the owner's phone. */
export interface CardSunConfig extends SunKeys {
  uid: string
  /** Counter of the last tap whose request was finished (paid or declined). */
  lastCounter: number
  /** A tap that verified but is still waiting for the owner: its request id and counter. */
  pending?: { id: string; counter: number }
}
export async function getCardSun(hash: string): Promise<CardSunConfig | null> {
  const raw = await secureGetItem(sunKey(hash))
  return raw ? (JSON.parse(raw) as CardSunConfig) : null
}
export async function setCardSun(hash: string, cfg: CardSunConfig): Promise<void> {
  await secureSetItem(sunKey(hash), JSON.stringify(cfg))
}

async function seenNonces(): Promise<string[]> {
  try { return JSON.parse((await AsyncStorage.getItem(SEEN_KEY)) ?? '[]') } catch { return [] }
}
async function markSeen(nonce: string): Promise<void> {
  const list = await seenNonces()
  list.push(nonce)
  await AsyncStorage.setItem(SEEN_KEY, JSON.stringify(list.slice(-SEEN_MAX)))
}

// ── Owner side: handling a request ──────────────────────────────────────────

export interface OwnerCard {
  deviceHash: string
  label: string
  agentIndex: number
  agentPublicKey: string
  agentSecret: string
}

export interface OwnerDeps {
  networkPassphrase: string
  getPolicy: (card: OwnerCard) => Promise<NoirAgentPolicy | null>
  getDailyRemaining: (card: OwnerCard) => Promise<bigint | null>
  getEscrow: (card: OwnerCard) => Promise<bigint>
  getAutoApprove: (hash: string) => Promise<bigint>
  getSun: (hash: string) => Promise<CardSunConfig | null>
  setSun: (hash: string, cfg: CardSunConfig) => Promise<void>
  seen: (nonce: string) => Promise<boolean>
  markSeen: (nonce: string) => Promise<void>
  /** Signs and submits the card payment (payment_escrow.pay); returns the tx hash. */
  /** `asset` is the request's token contract; the contract refuses it unless it is the card's. */
  pay: (card: OwnerCard, merchant: string, amountStroops: bigint, asset: string) => Promise<string>
  /** Asks the owner (sign sheet in the app, or a notification). Resolves null when nobody answered yet. */
  confirm: (card: OwnerCard, signed: SignedPaymentRequest, ctx: { newPayee: boolean }) => Promise<boolean | null>
  /** Whether the owner approved this payee address by hand before. Default: no, so every payment asks. */
  isKnownPayee?: (address: string) => Promise<boolean>
  /** Records a payee the owner just approved by hand. */
  rememberPayee?: (address: string) => Promise<void>
  /**
   * Starts looking, in the background, whether the relay already lists this request as paid (another
   * phone may hold this card's key). Returns what is known so far; nothing ever waits for it.
   */
  watchPaid?: (id: string) => () => boolean
  report: (id: string, card: OwnerCard, result: { status: 'paid'; txHash: string } | { status: 'declined'; reason: string }) => Promise<void>
  /**
   * The card's PIN on this phone. A card with a PIN pays only when the request
   * carries the right one, and then without asking; one without a PIN asks the owner.
   */
  pins?: { status: (hash: string) => Promise<PinStatus>; check: (hash: string, pin: string) => Promise<PinCheck> }
  /** The card just locked after too many wrong PINs. */
  onPinLocked?: (card: OwnerCard) => void
  now?: () => number
}

export type OwnerOutcome =
  | { outcome: 'paid'; txHash: string }
  | { outcome: 'declined'; reason: string }
  | { outcome: 'waiting' }

const REFUSAL_TEXT: Record<string, string> = {
  no_agent: 'This card is frozen or has no agent.',
  wrong_agent: 'This card’s agent key isn’t on this phone.',
  wrong_asset: 'The card can’t pay in that asset.',
  invalid_amount: 'The amount isn’t valid.',
  over_limit: 'Over the card’s per-payment limit.',
  over_period_cap: 'Over the card’s daily limit.',
  expired: 'The card’s authorization has expired.',
  insufficient_escrow: 'Not enough in the card’s tap balance.',
}

/**
 * One relay request on the owner's phone. Checks run in this order: the
 * request itself (signature, network, expiry, nonce), the card's tap proof,
 * then the on-chain policy. The nonce is recorded before signing, so it is
 * never signed twice even if the app dies mid-payment.
 */
export async function handleOwnerRequest(
  id: string, signed: SignedPaymentRequest, card: OwnerCard, deps: OwnerDeps, sealedPin?: unknown,
): Promise<OwnerOutcome> {
  const now = deps.now?.() ?? Date.now()
  // The tap counter is committed only once the request is final, so a
  // request that waits for the owner can be checked again on the next poll
  // without looking like a copied tap.
  let finishSun = async () => {}
  const decline = async (reason: string): Promise<OwnerOutcome> => {
    await finishSun().catch(() => {})
    await deps.report(id, card, { status: 'declined', reason }).catch(() => {})
    return { outcome: 'declined', reason }
  }

  const alreadySeen = await deps.seen(signed.request.nonce)
  const check = verifyPaymentRequest(signed, { networkPassphrase: deps.networkPassphrase, now, seenNonce: () => alreadySeen })
  if (!check.ok) {
    // A handled request is ignored, not answered again, also when its time is over by now.
    if (alreadySeen || check.reason === 'replayed') return { outcome: 'declined', reason: 'Already handled' }
    return decline(`Request refused (${check.reason.replace('_', ' ')})`)
  }
  if (signed.request.deviceHash !== card.deviceHash) return decline('Request is for another card')

  // NTAG 424 DNA: a card set up with keys must prove this tap is fresh.
  const sun = await deps.getSun(card.deviceHash)
  if (sun) {
    if (!signed.request.sun) return decline('This card needs its tap proof (NTAG 424), and none was sent')
    // Another request still waiting holds its counter too: a copy of that tap
    // under a new request id is a replay.
    const floor = sun.pending && sun.pending.id !== id ? Math.max(sun.lastCounter, sun.pending.counter) : sun.lastCounter
    const r = verifySun(signed.request.sun, sun, { expectedUid: sun.uid, lastCounter: floor })
    if (!r.ok) return decline(r.reason === 'replayed' ? 'Copied or replayed tap' : 'Tap proof didn’t verify')
    const counter = r.counter
    await deps.setSun(card.deviceHash, { ...sun, pending: { id, counter } })
    finishSun = async () => {
      finishSun = async () => {}
      const now = await deps.getSun(card.deviceHash)
      if (!now) return // the card's keys were removed meanwhile
      const pending = now.pending?.id === id ? undefined : now.pending
      await deps.setSun(card.deviceHash, { ...now, lastCounter: Math.max(now.lastCounter, counter), pending })
    }
  }

  const paidElsewhere = deps.watchPaid?.(id)
  const [policy, periodRemaining, escrowBalance, autoApproveCap] = await Promise.all([
    deps.getPolicy(card), deps.getDailyRemaining(card), deps.getEscrow(card), deps.getAutoApprove(card.deviceHash),
  ])
  const decision: PaymentDecision = decidePaymentRequest({
    request: signed.request, agent: card.agentPublicKey, policy, periodRemaining, escrowBalance, autoApproveCap,
    freshTap: !!sun, // reached only if the proof verified (checked above)
    now: new Date(now),
  })
  if (decision.action === 'refuse') return decline(REFUSAL_TEXT[decision.reason] ?? 'Refused')

  // A plain NTAG213 card sends the same ID on every tap, so its ID alone
  // proves nothing: someone who read it once could ask again and again.
  // Without a verified NTAG 424 tap proof, the owner approves every payment;
  // auto-approve only applies to taps that proved they are fresh.
  // Nobody can be told apart as a "merchant", so auto-approve also needs a
  // payee the owner approved by hand before.
  const payee = signed.request.merchant
  const pinStatus = deps.pins ? await deps.pins.status(card.deviceHash) : null
  if (pinStatus?.set) {
    // The PIN is the approval, like a debit card at a shop's terminal. Every
    // answer here is final for this request, so its nonce is spent first: a
    // request polled again never costs a second try.
    const refuse = async (reason: string) => { await deps.markSeen(signed.request.nonce); return decline(reason) }
    if (pinStatus.locked) return refuse(pinRefusalText({ ok: false, reason: 'locked' }))
    if (sealedPin === undefined) return refuse('This card needs its PIN. Tap it again and enter the PIN.')
    const typed = openPin(sealedPin, card.agentSecret, paymentRequestBytes(signed.request))
    if (typed === null) return refuse('The PIN couldn’t be read. Tap the card again.')
    const c = await deps.pins!.check(card.deviceHash, typed)
    if (!c.ok) {
      if (c.reason === 'wrong' && c.nowLocked) deps.onPinLocked?.(card)
      return refuse(pinRefusalText(c))
    }
    if ((deps.now?.() ?? Date.now()) / 1000 > signed.request.expiresAt) return refuse('Request expired before the PIN was checked')
  } else {
    const knownPayee = (await deps.isKnownPayee?.(payee)) ?? false
    if (decision.action === 'confirm' || !sun || !knownPayee) {
      const answer = await deps.confirm(card, signed, { newPayee: !knownPayee })
      if (answer === null) return { outcome: 'waiting' }
      if (!answer) {
        await deps.markSeen(signed.request.nonce)
        return decline('The card owner declined')
      }
      // The owner may answer close to the deadline.
      if ((deps.now?.() ?? Date.now()) / 1000 > signed.request.expiresAt) return decline('Request expired before it was approved')
      await deps.rememberPayee?.(payee).catch(() => {})
    }
  }

  await deps.markSeen(signed.request.nonce)
  if (paidElsewhere?.()) {
    await finishSun().catch(() => {})
    return { outcome: 'declined', reason: 'Already paid' }
  }
  try {
    const txHash = await deps.pay(card, signed.request.merchant, BigInt(signed.request.amount), signed.request.asset)
    await finishSun().catch(() => {})
    await deps.report(id, card, { status: 'paid', txHash }).catch(() => {})
    return { outcome: 'paid', txHash }
  } catch (e: any) {
    // Submitted, but Stellar never answered: it may still be paid, so don't
    // say it failed. The payee checks this hash on-chain before accepting it.
    if (e?.unconfirmedHash) {
      await finishSun().catch(() => {})
      await deps.report(id, card, { status: 'paid', txHash: e.unconfirmedHash }).catch(() => {})
      return { outcome: 'paid', txHash: e.unconfirmedHash }
    }
    return decline(`Payment failed: ${(e as Error)?.message ?? e}`.slice(0, 120))
  }
}

/** Open requests for one card, signed by its agent key (the relay checks it against the contracts). */
export async function pollCard(card: OwnerCard): Promise<{ id: string; signed: SignedPaymentRequest; pin?: SealedPin }[]> {
  const { requests } = await relayFetch<{ requests: { id: string; signed: SignedPaymentRequest; pin?: SealedPin }[] }>(
    `/v1/relay/devices/${card.deviceHash}/requests`,
    { headers: relayAuthHeaders(card.agentSecret, 'poll', card.deviceHash) },
  )
  return requests
}

export async function reportResult(id: string, card: OwnerCard, result: { status: 'paid'; txHash: string } | { status: 'declined'; reason: string }) {
  await relayFetch(`/v1/relay/requests/${id}/result`, {
    method: 'POST', body: JSON.stringify(result), headers: relayAuthHeaders(card.agentSecret, 'result', id),
  })
}

const PAID_LOOK_MS = 3_000

/**
 * Looks up a request's status now and every few seconds until stopped. Only a
 * clear "paid" counts: an error or a missing request says nothing.
 */
export function watchPaid(id: string): { paid: () => boolean; stop: () => void } {
  let paid = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const look = async () => {
    const s = await relayFetch<{ status?: RelayStatus }>(`/v1/relay/requests/${id}`).catch(() => null)
    paid = s?.status === 'paid'
    if (!paid && !stopped) timer = setTimeout(() => void look(), PAID_LOOK_MS)
  }
  void look()
  return { paid: () => paid, stop: () => { stopped = true; clearTimeout(timer) } }
}

// ── Owner side: telling the relay about a payment ───────────────────────────

const UNSENT_KEY = 'noir.relay.unsentReports'
/** The relay forgets a request a few minutes after it was made, so an older report can't be heard. */
const UNSENT_KEEP_MS = 5 * 60_000
const REPORT_TRIES = 12
const REPORT_TIMEOUT_MS = 10_000

interface PaidReport { id: string; deviceHash: string; txHash: string; at: number }
const unsent = new Map<string, PaidReport>()
const sending = new Set<string>()

/** Reads, once, what an earlier run of the app couldn't send. */
let loading: Promise<void> | null = null
const loadUnsent = () => (loading ??= (async () => {
  try {
    const saved = JSON.parse((await AsyncStorage.getItem(UNSENT_KEY)) ?? '[]') as PaidReport[]
    for (const r of saved) if (!unsent.has(r.id)) unsent.set(r.id, r)
  } catch { /* unreadable: nothing to resend */ }
})())
async function saveUnsent(): Promise<void> {
  await loadUnsent()
  await AsyncStorage.setItem(UNSENT_KEY, JSON.stringify([...unsent.values()])).catch(() => {})
}

/** Sends one report until the relay hears it, says the request is gone (404) or settled (409), or the tries run out. */
async function sendReport(r: PaidReport, card: OwnerCard): Promise<void> {
  if (sending.has(r.id)) return
  sending.add(r.id)
  for (let i = 0; i < REPORT_TRIES; i++) {
    if (i > 0) await new Promise((done) => setTimeout(done, Math.min(1000 * 2 ** (i - 1), 8000)))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        reportResult(r.id, card, { status: 'paid', txHash: r.txHash }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('No answer from the relay')), REPORT_TIMEOUT_MS) }),
      ])
      break
    } catch (e: any) {
      if (e?.status === 404 || e?.status === 409) break
    } finally {
      clearTimeout(timer)
    }
  }
  unsent.delete(r.id)
  sending.delete(r.id)
  await saveUnsent()
}

/** Reports a payment in the background, so the caller never waits. The hash is kept on disk until it is sent. */
export function reportPaid(id: string, card: OwnerCard, txHash: string): void {
  const r: PaidReport = { id, deviceHash: card.deviceHash, txHash, at: Date.now() }
  unsent.set(id, r)
  void saveUnsent()
  void sendReport(r, card)
}

/** Goes on with reports an earlier run of the app couldn't send. */
export async function resumeReports(cards: OwnerCard[]): Promise<void> {
  await loadUnsent()
  for (const r of [...unsent.values()]) {
    if (sending.has(r.id)) continue
    const card = cards.find((c) => c.deviceHash === r.deviceHash)
    if (Date.now() - r.at > UNSENT_KEEP_MS) { unsent.delete(r.id); void saveUnsent() }
    else if (card) void sendReport(r, card)
  }
}

export const relayStore = {
  seen: async (nonce: string) => (await seenNonces()).includes(nonce),
  markSeen,
}

/**
 * Sets up a card's NTAG 424 tap proofs from one tap: checks the keys the
 * owner entered against the proof the card just produced, and returns the
 * config to store (its UID and the counter, so this proof can't be reused).
 * Throws a sentence the UI can show.
 */
export function sunConfigFromTap(keys: SunKeys, ndefUrl: string | undefined): CardSunConfig {
  const clean = (k: string) => k.replace(/\s+/g, '').toLowerCase()
  const k = { metaReadKey: clean(keys.metaReadKey), fileReadKey: clean(keys.fileReadKey) }
  if (!/^[0-9a-f]{32}$/.test(k.metaReadKey) || !/^[0-9a-f]{32}$/.test(k.fileReadKey)) {
    throw new Error('Each key is 32 hexadecimal characters (16 bytes).')
  }
  const sun = ndefUrl ? parseSunUrl(ndefUrl) : null
  if (!sun) throw new Error('This card didn’t send a tap proof. Set it up for SUN first (NXP TagXplorer or TagWriter).')
  const r = verifySun(sun, k)
  if (!r.ok) throw new Error(r.reason === 'bad_picc' || r.reason === 'bad_mac' ? 'Those keys don’t match this card.' : 'The card’s tap proof couldn’t be read.')
  return { ...k, uid: r.uid, lastCounter: r.counter }
}

export async function removeCardSun(hash: string): Promise<void> {
  await secureDeleteItem(sunKey(hash))
}

/** Forget these cards' tap keys and auto-approve amounts, every known payee and unsent report. Only for a full erase. */
export async function clearRelaySettings(hashes: string[]): Promise<void> {
  unsent.clear()
  await Promise.allSettled([
    ...hashes.flatMap((h) => [removeCardSun(h), AsyncStorage.removeItem(autoKey(h)), cardPin.remove(h)]),
    AsyncStorage.removeItem(PAYEES_KEY),
    AsyncStorage.removeItem(UNSENT_KEY),
  ])
}
