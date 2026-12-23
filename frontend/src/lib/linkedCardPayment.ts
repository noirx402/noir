/**
 * Taking a card payment: what the unit picker offers, the checks every tap
 * goes through, and the whole payment for a card linked on this phone.
 *
 * A tap always spends the card's tap balance (payment_escrow), so the limits,
 * expiry and freeze that Stellar enforces apply. It never spends the XLM in
 * the card agent's own account; that XLM only pays network fees.
 */
import type { Device } from '@/types'
import type { ReceiptData } from '@/lib/receipt'
import { x402, assetOfToken, defaultCardAsset, tokenContractOf, tokenLabel, type CardTokenChoice } from '@/domain/x402'
import { describeContractError } from '@/domain/contractErrors'
import { stellarService } from '@/services/stellar-service'
import { startLocalTx, settleLocalTx, dropLocalTx } from '@/lib/localTx'
import { settleFailure } from '@/lib/sendPayment'
import { spendableBalance, toStellarAmount } from '@/lib/stellarAccount'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { useAppStore } from '@/store/useAppStore'
import { formatFullAmount } from '@/components/ui/format'

/** What a tap can be charged in. Shown next to the amount before the card is tapped. */
export type ChargeUnit = CardTokenChoice
export const CHARGE_UNITS: { value: ChargeUnit; label: string }[] = [
  { value: 'USDC', label: 'USDC' },
  { value: 'XLM', label: 'XLM' },
]

/**
 * Below this the agent can't pay any network fee, so don't even try. The real
 * fee is only known at submission: a card's first payment also pays Stellar's
 * storage rent, which moves a lot. If that is too much, Stellar refuses the
 * payment and says what it needed (`feeNeededXlm`).
 */
export const MIN_FEE_XLM = 0.01

/** The screen that fixes a refused tap: /agent-fund in this mode. */
export type CardFix = 'escrow' | 'topup'
export const CARD_FIX_LABEL: Record<CardFix, string> = {
  escrow: 'Add to tap balance',
  topup: 'Add XLM for fees',
}

/** A tap refused before anything was signed: nothing was charged. The message is shown as is. */
export class CardRefusedError extends Error {
  constructor(message: string, readonly fix?: CardFix) {
    super(message)
    this.name = 'CardRefusedError'
  }
}

/** The token contract a unit stands for on this network. */
export function chargeToken(unit: ChargeUnit): string {
  return tokenContractOf(unit === 'XLM' ? 'native' : defaultCardAsset())
}

/** Typed amount → smallest units (7 decimals). */
export function toStroops(amount: string | number): bigint {
  const n = Number(amount)
  return Number.isFinite(n) && n > 0 ? BigInt(Math.round(n * 10_000_000)) : 0n
}

/** 12.5 USDC is never charged as 12.5 XLM or the other way round. */
export function assertCardPaysIn(cardToken: string, unit: ChargeUnit): void {
  if (cardToken === chargeToken(unit)) return
  const other = CHARGE_UNITS.find((u) => chargeToken(u.value) === cardToken)?.value
  throw new CardRefusedError(other
    ? `This card pays in ${other}, not ${unit}. Nothing was charged. Choose ${other}, check the amount and tap again.`
    : `This card pays in ${tokenLabel(cardToken)}, which can’t be taken here. Nothing was charged.`)
}

/** The payment goes straight to this wallet, so it needs a trustline for the token (0.5 XLM reserve). */
export async function ensureCanReceive(token: string, keys: { stellarPublic: string; stellarSecret: string }): Promise<void> {
  const asset = assetOfToken(token)
  if (!asset || asset === 'native') return
  const bal = await stellarService.getBalanceStrict(keys.stellarPublic).catch((e: any) => {
    throw new CardRefusedError(`Couldn’t check your wallet, so nothing was charged. ${humanizeStellarError(e)}`)
  })
  if (bal.tokens?.some((t) => t.code === asset.code && t.issuer === asset.issuer)) return
  const added = await stellarService.changeTrust({ sourceSecret: keys.stellarSecret, code: asset.code, issuer: asset.issuer })
  if ('error' in added) throw new CardRefusedError(`Add ${asset.code} to your wallet to receive it. Nothing was charged. (${humanizeStellarError(added.error)})`)
}

/** Reasons Stellar would refuse this payment, in plain words, before signing. */
async function checkCard(device: Device, agentPub: string, owner: string, unit: ChargeUnit, amount: bigint): Promise<void> {
  const show = (v: bigint) => `${toStellarAmount(Number(v) / 1e7)} ${unit}`
  // Both throw when Stellar can't be reached, so "empty" and "frozen" are never guesses.
  const [balance, policy, token] = await Promise.all([
    x402.getEscrowBalance(device.deviceUidHash, owner),
    x402.getAgentPolicy(device.deviceUidHash, owner),
    x402.cardToken(device.deviceUidHash, owner),
  ])
  if (!policy) throw new CardRefusedError(`${device.label} is frozen or not authorized. Open the card to turn it on.`)
  assertCardPaysIn(token, unit)
  if (policy.agent !== agentPub) throw new CardRefusedError(`${device.label} is set up with a different agent on Stellar, so it can’t pay from here.`)
  if (policy.expiresAt !== 0n && Number(policy.expiresAt) * 1000 <= Date.now()) throw new CardRefusedError(`${device.label}’s authorization has expired. Open the card to set new limits.`)
  if (policy.maxAmountStroops > 0n && amount > policy.maxAmountStroops) throw new CardRefusedError(`Over the card’s limit of ${show(policy.maxAmountStroops)} per payment.`)
  if (policy.dailyCapStroops > 0n) {
    // Unreadable: leave it to the contract, which enforces it anyway.
    const left = (await x402.getDailyRemaining(device.deviceUidHash, agentPub, owner).catch(() => null))?.remaining
    if (left != null && amount > left) throw new CardRefusedError(`Over the card’s daily limit. It can still pay ${show(left)} today.`)
  }
  if (balance <= 0n) throw new CardRefusedError(`${device.label}’s tap balance is empty. Add to its tap balance first.`, 'escrow')
  if (amount > balance) throw new CardRefusedError(`${device.label} has only ${show(balance)} in its tap balance. Add to its tap balance first.`, 'escrow')
}

/** The agent signs and pays the network fee, so its account must exist and hold a little XLM. */
async function checkAgentFees(device: Device, agentPub: string): Promise<void> {
  const bal = await stellarService.getBalanceStrict(agentPub)
  if (bal.xlm > 0 && spendableBalance(bal.xlm, bal.subentryCount ?? 0) >= MIN_FEE_XLM) return
  // A new card's account doesn't exist yet. On Testnet, Friendbot opens it.
  if (bal.xlm <= 0 && stellarService.networkName !== 'mainnet' && await stellarService.fundAccount(agentPub)) {
    stellarService.invalidateBalance(agentPub)
    return
  }
  throw new CardRefusedError(`${device.label} needs a little XLM for network fees. Its tap balance wasn’t touched.`, 'topup')
}

export interface LinkedCardPayment {
  hash: string
  /** Stellar never answered: the payment may or may not go through. txMonitor finds out. */
  unconfirmed: boolean
  receipt: ReceiptData
}

/**
 * Charge a card linked on this phone, paid into this phone's wallet. Every
 * check runs before anything is signed; a CardRefusedError means nothing was
 * charged. Any other error is safe to show as is.
 */
export async function payFromLinkedCard(params: {
  device: Device
  unit: ChargeUnit
  amountStroops: bigint
  receiptTitle: string
}): Promise<LinkedCardPayment> {
  const { device, unit, amountStroops } = params
  if (amountStroops <= 0n) throw new CardRefusedError('Enter an amount greater than 0.')

  // Never fall back to agent 1: that would pay from another card.
  const agentIndex = await x402.resolveAgentIndex(device.deviceUidHash, device.agentPublicKey)
  if (agentIndex == null || !device.agentPublicKey) throw new CardRefusedError(`${device.label}’s agent key isn’t on this phone, so it can’t pay from here.`)
  const { walletService } = await import('@/services/wallet')
  const keys = await walletService.loadKeys()
  if (!keys?.stellarSecret) throw new CardRefusedError('Unlock your wallet to take card payments.')

  try {
    await checkCard(device, device.agentPublicKey, keys.stellarPublic, unit, amountStroops)
    await checkAgentFees(device, device.agentPublicKey)
    await ensureCanReceive(chargeToken(unit), keys)
  } catch (e) {
    if (e instanceof CardRefusedError) throw e
    throw new CardRefusedError(`Couldn’t check the card on Stellar, so nothing was charged. ${humanizeStellarError(e)}`)
  }

  const amountCents = Number(amountStroops) / 100_000
  const localId = startLocalTx({
    merchantName: `Tap · ${device.label}`,
    merchantId: device.agentPublicKey,
    amountCents: Math.round(amountCents),
    direction: 'in',
    deviceId: device.deviceUidHash,
    assetCode: unit,
  })
  const done = (hash: string, unconfirmed: boolean): LinkedCardPayment => ({
    hash,
    unconfirmed,
    receipt: {
      title: unconfirmed ? 'Payment not confirmed' : params.receiptTitle,
      amountCents, // unrounded: the receipt shows every decimal
      assetCode: unit,
      direction: 'in',
      // Submitted, not final yet, and the receipt says so.
      status: 'pending',
      createdAt: new Date().toISOString(),
      counterpartyLabel: 'From',
      counterparty: device.agentPublicKey,
      hash,
      note: unconfirmed
        ? 'Stellar hasn’t answered yet. Check Activity before you charge this card again.'
        : `Paid by ${device.label}`,
    },
  })
  try {
    const hash = await x402.authorizeFromEscrow({
      agentIndex,
      deviceHashHex: device.deviceUidHash,
      merchant: keys.stellarPublic,
      amountStroops,
      token: chargeToken(unit),
    })
    // Hash attached; txMonitor flips it to confirmed when the ledger closes.
    settleLocalTx(localId, { stellarTxHash: hash })
    useAppStore.getState().addPendingTxHash(hash)
    stellarService.invalidateBalance(keys.stellarPublic)
    return done(hash, false)
  } catch (e: any) {
    if (e?.feeNeededXlm) {
      // Refused before it ran: nothing happened, so nothing in Activity.
      dropLocalTx(localId)
      throw new CardRefusedError(`${device.label} needs up to ${toStellarAmount(Math.ceil(e.feeNeededXlm * 100) / 100)} XLM for this payment’s network fee. Nothing was charged.`, 'topup')
    }
    const message = describeContractError('payment_escrow', e)
    settleFailure(localId, e, message)
    if (e?.unconfirmedHash) return done(e.unconfirmedHash, true)
    throw new Error(message)
  }
}

/** Card payments waiting in the escrow for this wallet: '25.00 USDC and 3.00 XLM', or null when there are none. */
export async function pendingToClaim(merchant: string): Promise<string | null> {
  const parts = await Promise.all(CHARGE_UNITS.map(async ({ value }) => {
    const units = await x402.getPendingBalance(merchant, undefined, chargeToken(value))
    return units > 0 ? `${formatFullAmount(toStellarAmount(units / 1e7))} ${value}` : null
  }))
  return parts.filter(Boolean).join(' and ') || null
}

/** The asset a QR request asks for in a unit: code, plus the issuer for a token. */
export function requestAsset(unit: ChargeUnit): { code: string; issuer?: string } {
  const a = unit === 'XLM' ? 'native' : defaultCardAsset()
  return a === 'native' ? { code: 'XLM' } : a
}

/** Does this wallet hold the unit? Without a trustline, a USDC payment to it would fail. */
export function walletAccepts(unit: ChargeUnit, tokens?: { code: string; issuer: string }[]): boolean {
  const a = requestAsset(unit)
  return !a.issuer || !!tokens?.some((t) => t.code === a.code && t.issuer === a.issuer)
}
