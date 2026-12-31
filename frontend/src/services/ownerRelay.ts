/**
 * Runs the owner's side of the payment relay: while Noir is open it checks
 * the relay every few seconds for taps on this phone's cards; in the
 * background it keeps checking while the OS lets the app run. A request needs
 * an answer within a minute, so payments that need approval work best with
 * the app open; small taps under the card's auto-approve amount pay on their
 * own.
 */
import { AppState, Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import { Keypair } from '@stellar/stellar-sdk'
import type { SignedPaymentRequest } from '@noirx402/agent-sdk'
import { Config } from '@/constants/config'
import { useAppStore } from '@/store/useAppStore'
import { x402, tokenLabel } from '@/domain/x402'
import { popup } from '@/components/popup/Popup'
import { logger } from '@/lib/logger'
import {
  getAutoApprove, getCardSun, setCardSun, handleOwnerRequest, pollCard, relayConfigured, relayStore, reportPaid, reportResult, resumeReports, watchPaid, isKnownPayee, rememberPayee, cardPin,
  type OwnerCard, type OwnerDeps,
} from '@/services/paymentRelay'
import { PAYMENTS_CHANNEL } from '@/services/paymentNotifier'

const FOREGROUND_MS = 3_000
const BACKGROUND_MS = 15_000

const xlmText = (stroops: string | bigint) =>
  (Number(BigInt(stroops)) / 1e7).toLocaleString(undefined, { maximumFractionDigits: 7 })

/** Cards linked here whose agent key is on this phone: the only ones this phone can pay for. */
async function ownerCards(): Promise<OwnerCard[]> {
  const { devices } = useAppStore.getState()
  const out: OwnerCard[] = []
  for (const d of devices) {
    if (!d.agentPublicKey) continue
    const index = await x402.resolveAgentIndex(d.deviceUidHash, d.agentPublicKey).catch(() => null)
    if (index == null) continue
    const secret = await x402.getAgentSecret(index)
    if (!secret) continue
    out.push({ deviceHash: d.deviceUidHash, label: d.label, agentIndex: index, agentPublicKey: Keypair.fromSecret(secret).publicKey(), agentSecret: secret })
  }
  return out
}

const notified = new Set<string>()
const busy = new Set<string>()

function deps(id: string, watches: { stop: () => void }[]): OwnerDeps {
  const source = () => useAppStore.getState().user?.stellarPublicKey ?? ''
  return {
    networkPassphrase: Config.networkPassphrase,
    getPolicy: async (card) => {
      const p = await x402.getAgentPolicy(card.deviceHash, source() || card.agentPublicKey)
      return p && {
        agent: p.agent, asset: p.asset, maxAmount: p.maxAmountStroops,
        expiresAt: p.expiresAt === 0n ? null : new Date(Number(p.expiresAt) * 1000),
        periodSecs: p.periodSecs, periodCap: p.dailyCapStroops,
      }
    },
    getDailyRemaining: async (card) => (await x402.getDailyRemaining(card.deviceHash, card.agentPublicKey, source() || card.agentPublicKey)).remaining,
    getEscrow: (card) => x402.getEscrowBalance(card.deviceHash, source() || card.agentPublicKey),
    getAutoApprove,
    getSun: getCardSun,
    setSun: setCardSun,
    seen: relayStore.seen,
    markSeen: relayStore.markSeen,
    pay: (card, merchant, amountStroops, asset) => x402.authorizeFromEscrow({ agentIndex: card.agentIndex, deviceHashHex: card.deviceHash, merchant, amountStroops, token: asset }),
    confirm: (card, signed, ctx) => confirmWithOwner(id, card, signed, ctx.newPayee),
    isKnownPayee,
    rememberPayee,
    watchPaid: (rid) => {
      const watch = watchPaid(rid)
      watches.push(watch)
      return watch.paid
    },
    report: async (rid, card, result) => (result.status === 'paid' ? reportPaid(rid, card, result.txHash) : reportResult(rid, card, result)),
    pins: cardPin,
    onPinLocked: (card) => {
      void Notifications.scheduleNotificationAsync({
        content: {
          title: `${card.label} is locked`,
          body: 'Someone entered a wrong PIN 3 times. Nothing was paid. Set a new PIN in Noir to use the card again.',
        },
        trigger: Platform.OS === 'android' ? { channelId: PAYMENTS_CHANNEL } : null,
      }).catch(() => {})
    },
  }
}

/** In the app: the sign sheet. In the background: a notification, then ask when the app opens. */
async function confirmWithOwner(id: string, card: OwnerCard, signed: SignedPaymentRequest, newPayee: boolean): Promise<boolean | null> {
  const r = signed.request
  const unit = tokenLabel(r.asset)
  const named = r.label ? `“${r.label}”` : 'Someone'
  if (AppState.currentState !== 'active') {
    if (!notified.has(id)) {
      notified.add(id)
      await Notifications.scheduleNotificationAsync({
        content: {
          title: `Approve ${xlmText(r.amount)} ${unit}?`,
          body: `${named} wants to charge ${card.label}${newPayee ? ' (a payee you haven’t paid before)' : ''}. Open Noir within a minute to approve.`,
          data: { relayRequest: id },
        },
        trigger: Platform.OS === 'android' ? { channelId: PAYMENTS_CHANNEL } : null,
      }).catch(() => {})
    }
    return null
  }
  return popup.sign({
    title: `Pay ${xlmText(r.amount)} ${unit}?`,
    message: newPayee
      ? 'Your card was tapped by someone you haven’t paid before. The name below is what they typed and isn’t checked. Approve only if you just tapped your card here.'
      : 'Your card was tapped. Approve only if it was you.',
    icon: 'card-outline',
    details: [
      { label: 'Name they gave', value: r.label ?? 'None' },
      { label: 'Pays to', value: `${r.merchant.slice(0, 6)}…${r.merchant.slice(-6)}` },
      { label: 'Payee', value: newPayee ? 'New: first payment' : 'Paid before' },
      { label: 'Card', value: card.label },
      { label: 'Amount', value: `${xlmText(r.amount)} ${unit}`, emphasis: true },
    ],
    confirmLabel: 'Approve',
    cancelLabel: 'Decline',
  })
}

let running: Promise<void> | null = null

/** One pass over every card's open requests. */
export function checkRelayOnce(): Promise<void> {
  if (!relayConfigured()) return Promise.resolve()
  running ??= (async () => {
    try {
      const cards = await ownerCards()
      void resumeReports(cards)
      for (const card of cards) {
        let open: Awaited<ReturnType<typeof pollCard>> = []
        try { open = await pollCard(card) } catch (e: any) { logger.debug('[relay] poll failed', e?.message); continue }
        for (const { id, signed, pin } of open) {
          if (busy.has(id)) continue
          busy.add(id)
          const watches: { stop: () => void }[] = []
          try {
            const r = await handleOwnerRequest(id, signed, card, deps(id, watches), pin)
            if (r.outcome === 'paid') {
              useAppStore.getState().addPendingTxHash(r.txHash)
              logger.debug('[relay] paid', id, r.txHash)
            }
          } catch (e: any) {
            logger.warn('[relay] request failed', e?.message)
          } finally {
            watches.forEach((w) => w.stop())
            busy.delete(id)
          }
        }
      }
    } finally {
      running = null
    }
  })()
  return running
}

/** Starts checking; faster while the app is open. Returns a stop function. */
export function startOwnerRelay(): () => void {
  if (!relayConfigured()) return () => {}
  let timer: ReturnType<typeof setInterval> | null = null
  const schedule = (ms: number) => {
    if (timer) clearInterval(timer)
    timer = setInterval(() => { void checkRelayOnce() }, ms)
  }
  schedule(AppState.currentState === 'active' ? FOREGROUND_MS : BACKGROUND_MS)
  void checkRelayOnce()
  const sub = AppState.addEventListener('change', (s) => {
    schedule(s === 'active' ? FOREGROUND_MS : BACKGROUND_MS)
    if (s === 'active') void checkRelayOnce()
  })
  return () => { sub.remove(); if (timer) clearInterval(timer) }
}
