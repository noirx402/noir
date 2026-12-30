import { useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import * as Haptics from 'expo-haptics'
import { Keypair } from '@stellar/stellar-sdk/axios'
import { AmountEntry } from '@/components/flow/AmountEntry'
import { ProcessingOverlay, stepsAt, type ProcessingStep } from '@/components/flow/ProcessingOverlay'
import { useAppStore } from '@/store/useAppStore'
import { x402, InsufficientFundsError, DeviceNotLinkedError, DeviceOwnedByOtherWalletError, assetOfToken, tokenLabel } from '@/domain/x402'
import { stellarService } from '@/services/stellar-service'
import { spendableBalance } from '@/lib/stellarAccount'
import { keypadValueToNumber } from '@/lib/keypadInput'
import { formatAmount, shortAddress } from '@/lib/txFormat'
import { openReceipt } from '@/lib/receipt'
import { startLocalTx, noteSent, settleLocalTx, dropLocalTx } from '@/lib/localTx'
import { describeContractError } from '@/domain/contractErrors'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { Group, GroupValueRow, TextAction } from '@/components/ui/List'
import { logger } from '@/lib/logger'
import { settleFailure } from '@/lib/sendPayment'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { AmountText } from '@/screens/SendScreen'
import { ErrorState } from '@/components/ui/ErrorState'

type Mode = 'topup' | 'escrow'

interface AgentLookup {
  /** Agent index whose key is on this phone; null when it isn't. */
  index: number | null
  pub: string | null
}

/** A new account locks 1 XLM (2 × 0.5 base reserve), so 1 more is left for fees. */
const MIN_CREATE_ACCOUNT_XLM = 2

const COPY: Record<Mode, { title: string; explainer: string; cta: string; receiptTitle: string; note: string }> = {
  // XLM for the card's agent wallet. It only pays network fees: a tap never spends it.
  topup: {
    title: 'Add XLM for fees',
    explainer: 'Pays Stellar’s network fees when this card is tapped. The payments themselves come from the tap balance. If you revoke the card, what’s left returns to your main wallet, except the 1 XLM Stellar keeps in its account.',
    cta: 'Review',
    receiptTitle: 'XLM for card fees',
    note: 'Network fees for',
  },
  // The main funding action and the default: taps pay from this.
  escrow: {
    title: 'Add to tap balance',
    explainer: 'Holds funds in a Stellar contract for this card. Taps are paid from it, within the card’s limits. You can withdraw what’s left at any time.',
    cta: 'Review deposit',
    receiptTitle: 'Tap balance deposit',
    note: 'Prepaid tap balance for',
  },
}

export function AgentFundScreen() {
  const router = useRouter()
  const { id, mode: modeParam } = useLocalSearchParams<{ id: string; mode?: string }>()
  const mode: Mode = modeParam === 'topup' ? 'topup' : 'escrow'
  const copy = COPY[mode]
  const { devices, user, balance } = useAppStore()
  const device = devices.find((d) => d.id === id) ?? null

  const [amount, setAmount] = useState('')
  const [step, setStep] = useState<'amount' | 'review'>('amount')
  // Seed from the cached dashboard balance so the screen is usable instantly; refreshed below.
  const [spendable, setSpendable] = useState<number | null>(
    mode === 'topup' && balance.xlm > 0 ? spendableBalance(balance.xlm, balance.subentryCount ?? 0) : null,
  )
  const [balanceFailed, setBalanceFailed] = useState(false)
  const [agentPub, setAgentPub] = useState<string | null>(null)
  const [agentExists, setAgentExists] = useState(true)
  // Which agent wallet this card funds. topUpAgent() falls back to agent 1
  // when no index is passed, which on a phone with several cards would pay
  // the wrong agent — so submit always waits for this. It is kept as a
  // promise, not a gate on the button: SecureStore reads on Android are slow
  // and queue behind other screens, so Confirm stays tappable and the wait
  // shows up as the first step of the progress screen instead.
  const lookupRef = useRef<Promise<AgentLookup> | null>(null)
  const [lookupMissing, setLookupMissing] = useState(false)
  const [processing, setProcessing] = useState<ProcessingStep[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  // The tap balance is held in the card's token (USDC by default); a top-up
  // of the card's agent wallet is always XLM, which pays its network fees.
  const [token, setToken] = useState<string | null>(null)
  const [tokenFailed, setTokenFailed] = useState(false)
  // Until the card's token is known, no unit is shown and nothing can be sent.
  const unit = mode === 'topup' ? 'XLM' : token ? tokenLabel(token) : ''
  useEffect(() => {
    if (mode !== 'escrow' || !device || !user?.stellarPublicKey) return
    x402.cardToken(device.deviceUidHash, user.stellarPublicKey).then(setToken).catch(() => setTokenFailed(true))
  }, [mode, device?.id, user?.stellarPublicKey])

  // Main-wallet balance in that unit, refreshed in the background.
  useEffect(() => {
    let cancelled = false
    if (!user?.stellarPublicKey) return
    if (mode === 'escrow' && !token) return
    stellarService.getBalanceStrict(user.stellarPublicKey)
      .then((bal) => {
        if (cancelled) return
        const a = mode === 'escrow' && token ? assetOfToken(token, bal.tokens ?? []) : 'native'
        if (a === 'native' || a === null) { setSpendable(a === null ? 0 : spendableBalance(bal.xlm, bal.subentryCount ?? 0)); return }
        const held = bal.tokens?.find((t) => t.code === a.code && t.issuer === a.issuer)
        setSpendable(held ? Math.max(0, Number(held.balance) - Number(held.sellingLiabilities ?? 0)) : 0)
      })
      .catch((e: any) => {
        logger.warn('fund: balance read failed', e?.message)
        if (!cancelled) setBalanceFailed(true)
      })
    return () => { cancelled = true }
  }, [user?.stellarPublicKey, token, mode])

  const startLookup = (): Promise<AgentLookup> => {
    if (!device) return Promise.resolve({ index: null, pub: null })
    const p = (async (): Promise<AgentLookup> => {
      const index = await x402.resolveAgentIndex(device.deviceUidHash, device.agentPublicKey)
      // The key is on this phone, so derive the address locally instead of a network read.
      const secret = index != null ? await x402.getAgentSecret(index) : null
      return { index: secret ? index : null, pub: secret ? Keypair.fromSecret(secret).publicKey() : device.agentPublicKey ?? null }
    })()
    lookupRef.current = p
    p.then((r) => {
      if (lookupRef.current !== p) return
      setAgentPub(r.pub)
      setLookupMissing(mode === 'topup' && r.index == null)
      // Only matters for the 1 XLM first-deposit minimum; never blocks anything.
      if (mode === 'topup' && r.pub) stellarService.accountExists(r.pub).then(setAgentExists).catch(() => {})
    }).catch((e: any) => {
      logger.warn('fund: agent lookup failed', e?.message)
      // Forget the failure so the next Confirm retries it.
      if (lookupRef.current === p) lookupRef.current = null
    })
    return p
  }

  useEffect(() => {
    startLookup()
  }, [device?.id, mode])

  const value = keypadValueToNumber(amount)
  const validation = (() => {
    if (value <= 0) return null
    if (spendable != null && value > spendable) return unit === 'XLM' ? `Only ${formatAmount(Math.floor(spendable * 100))} XLM available after the network reserve` : `Only ${formatAmount(Math.floor(spendable * 100))} ${unit} in your wallet. Swap some XLM to ${unit} first.`
    if (mode === 'topup' && !agentExists && value < MIN_CREATE_ACCOUNT_XLM) {
      return `The first deposit to a card must be at least ${MIN_CREATE_ACCOUNT_XLM} XLM to open its wallet on Stellar`
    }
    return null
  })()

  const caption = tokenFailed
    ? 'Couldn’t check which token this card uses. Check your connection and open this screen again.'
    : spendable != null
    ? `Available ${formatAmount(Math.floor(spendable * 100))} ${unit} in your main wallet`
    : balanceFailed ? 'Couldn’t check your balance. Check your connection.' : 'Checking your balance…'
  const cardLabel = device?.label ?? 'this card'

  // A plain payment costs almost nothing; a contract deposit can cost whole
  // XLM the first time, so ask Stellar before the user confirms.
  const [fee, setFee] = useState<number | 'failed' | null>(null)
  useEffect(() => {
    if (step !== 'review' || mode !== 'escrow' || !token || !device || !user?.stellarPublicKey) return
    let live = true
    setFee(null)
    x402.fundEscrowFee({ owner: user.stellarPublicKey, deviceHashHex: device.deviceUidHash, amount: value, token })
      .then((f) => { if (live) setFee(f) }, (e: any) => { logger.warn('fund: fee estimate failed', e?.message); if (live) setFee('failed') })
    return () => { live = false }
  }, [step, mode, token, device?.id, user?.stellarPublicKey, value])
  const xlmLeft = spendableBalance(balance.xlm, balance.subentryCount ?? 0) - (unit === 'XLM' ? value : 0)
  const feeShort = typeof fee === 'number' && balance.xlm > 0 && fee > xlmLeft
  const feeText = mode === 'topup' ? '~0.00001 XLM'
    : fee === null ? 'Checking…'
    : fee === 'failed' ? 'Couldn’t check'
    : `Up to ${fee < 0.01 ? '0.01' : (Math.ceil(fee * 100) / 100).toFixed(2)} XLM`

  const submit = async () => {
    if (!device || processing || !unit) return
    setError(null)
    const steps = (active: number) => stepsAt(
      ['Finding your card', 'Signing with your wallet', mode === 'topup' ? 'Sending to your card' : 'Adding to the tap balance', 'Confirming on Stellar'],
      active,
    )
    // Progress screen first, immediately — everything slow happens under it.
    setProcessing(steps(0))
    // Shows in Activity (wallet and this card) as Pending straight away.
    const localId = startLocalTx({
      merchantName: `${mode === 'topup' ? 'Card fees' : 'Top up'} · ${cardLabel}`,
      amountCents: Math.round(value * 100),
      assetCode: unit,
      direction: 'out',
      deviceId: device.deviceUidHash,
    })
    let reachedNetwork = false
    try {
      const { walletService } = await import('@/services/wallet')
      const keysP = walletService.loadKeys()
      const lookup = await (lookupRef.current ?? startLookup())
      if (mode === 'topup' && lookup.index == null) throw new Error('This card’s agent key isn’t on this phone, so it can’t get XLM for fees from here.')
      setProcessing(steps(1))
      const keys = await keysP
      if (!keys?.stellarSecret) throw new Error('This phone has no keys for your wallet. Import it again, then retry.')
      setProcessing(steps(2))
      reachedNetwork = true

      let hash: string
      if (mode === 'topup') {
        hash = await x402.topUpAgent(value, keys.stellarSecret, lookup.index!, noteSent(localId))
      } else {
        hash = await x402.fundEscrow({ walletSecret: keys.stellarSecret, deviceHashHex: device.deviceUidHash, amountXlm: value, token: token ?? undefined, beforeSend: noteSent(localId) })
      }
      setProcessing(steps(4))
      settleLocalTx(localId, { stellarTxHash: hash, status: 'confirmed' })
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})

      openReceipt(router, {
        title: copy.receiptTitle,
        amountCents: Math.round(value * 100),
        assetCode: unit,
        direction: 'out',
        status: 'confirmed',
        createdAt: new Date().toISOString(),
        counterpartyLabel: 'To',
        counterparty: mode === 'topup' ? lookup.pub ?? agentPub ?? undefined : undefined,
        hash,
        note: `${copy.note} ${cardLabel}`,
      })
    } catch (e: any) {
      // Failed before anything was sent → no activity entry; after → a failed one,
      // or still pending when Stellar never answered.
      if (reachedNetwork) settleFailure(localId, e)
      else dropLocalTx(localId)
      setProcessing(null)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {})
      if (e instanceof InsufficientFundsError || e instanceof DeviceNotLinkedError || e instanceof DeviceOwnedByOtherWalletError) setError(e.message)
      // Escrow failures carry payment_escrow error codes; a top-up is a plain payment.
      else setError(mode === 'escrow' || e?.unconfirmedHash ? describeContractError('payment_escrow', e) : humanizeStellarError(e))
      setStep('amount')
    }
  }

  if (!device) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title={copy.title} onBackPress={() => router.back()} />
        <ErrorState icon="search-outline" tone="neutral" title="Card not found" message="This card is no longer linked to this phone." primary={{ label: 'Back', onPress: () => router.back() }} />
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title={step === 'review' ? 'Review' : copy.title} onBackPress={() => (step === 'review' ? setStep('amount') : router.back())} />

      {step === 'amount' ? (
        <>
          <AmountEntry
            value={amount}
            onChangeValue={(v) => { setError(null); setAmount(v) }}
            caption={caption}
            assetCode={unit}
            error={error ?? validation}
            quickAmounts={mode === 'topup' ? [5, 10, 25, 50] : [10, 25, 50, 100]}
            ctaLabel="Review"
            onSubmit={() => setStep('review')}
            ctaDisabled={value <= 0 || !!validation || !unit}
          />
          {mode === 'escrow' && unit && unit !== 'XLM' && spendable != null && (spendable <= 0 || value > spendable) ? (
            <TextAction label={`Swap XLM to ${unit}`} icon="swap-horizontal-outline" onPress={() => router.push('/swap')} />
          ) : null}
        </>
      ) : (
        <View style={styles.flex}>
          {/* Scrolls on a small phone / large font; the Confirm button stays pinned below. */}
          <ScrollView style={styles.flex} contentContainerStyle={styles.reviewContent} showsVerticalScrollIndicator={false}>
            <View style={styles.reviewHero}>
              <Text style={styles.reviewLabel}>You’re adding</Text>
              <AmountText value={formatAmount(Math.round(value * 100))} size={44} asset={unit} />
            </View>
            <Group footer={copy.explainer} style={styles.reviewGroup}>
              <GroupValueRow label="From" value="Main wallet" />
              <GroupValueRow label="To" value={mode === 'topup' ? `${cardLabel} network fees` : `${cardLabel} tap balance`} />
              <GroupValueRow label="Network fee" value={feeText} last />
            </Group>
          </ScrollView>
          <View style={styles.reviewFooter}>
            {lookupMissing ? (
              <Text style={styles.lookupError} accessibilityLiveRegion="polite">
                This card’s agent key isn’t on this phone, so it can’t get XLM for fees from here.
              </Text>
            ) : null}
            {feeShort ? (
              <Text style={styles.lookupError} accessibilityLiveRegion="polite">
                You need up to {(Math.ceil((fee as number) * 100) / 100).toFixed(2)} XLM for the network fee. Stellar returns what it doesn’t use.
              </Text>
            ) : null}
            <Button
              label="Confirm"
              icon="checkmark"
              onPress={submit}
              disabled={lookupMissing || feeShort || (mode === 'escrow' && fee === null)}
              fullWidth
            />
          </View>
        </View>
      )}

      <ProcessingOverlay
        visible={!!processing}
        title={mode === 'topup' ? 'Adding XLM for fees' : 'Adding to tap balance'}
        subtitle={`${formatAmount(Math.round(value * 100))} ${unit} for ${cardLabel}`}
        steps={processing ?? undefined}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  reviewContent: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.md },
  reviewGroup: { marginTop: 0 },
  reviewFooter: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
  reviewHero: { alignItems: 'center', gap: Spacing.xs, paddingTop: Spacing.lg, paddingBottom: Spacing.xl },
  reviewLabel: { ...Type.subhead },
  lookupError: { ...Type.footnote, color: Colors.danger, textAlign: 'center', paddingBottom: Spacing.sm },
})
