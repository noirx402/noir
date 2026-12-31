import { useState, useCallback, useEffect, useRef } from 'react'
import { View, Text, StyleSheet, ScrollView, Platform, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import * as Haptics from 'expo-haptics'
import { sha256 } from '@noble/hashes/sha2.js'
import { Buffer } from 'buffer'
import { useAppStore } from '@/store/useAppStore'
import { NFCTag } from '@/types'
import { nfcService } from '@/services/nfc'
import { x402 } from '@/domain/x402'
import { CARD_FIX_LABEL, CHARGE_UNITS, CardRefusedError, assertCardPaysIn, ensureCanReceive, payFromLinkedCard, pendingToClaim, requestAsset, toStroops, type CardFix, type ChargeUnit } from '@/lib/linkedCardPayment'
import { keypadValueToNumber } from '@/lib/keypadInput'
import { useBackTo } from '@/hooks/useBackTo'
import { NumericKeypad } from '@/components/NumericKeypad'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { NfcScanPulse } from '@/components/brand/NfcScanPulse'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { Group, GroupRow } from '@/components/ui/List'
import { logger } from '@/lib/logger'
import { openReceipt } from '@/lib/receipt'
import { startLocalTx, settleLocalTx, dropLocalTx } from '@/lib/localTx'
import { ScreenHeader } from '@/components/ScreenHeader'
import { AmountText, AssetChip } from '@/screens/SendScreen'
import { ListRow, ListSection, TextAction } from '@/components/ui/List'
import { popup } from '@/components/popup/Popup'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { Ionicons } from '@expo/vector-icons'
import { TokenIcon } from '@/components/TokenIcon'
import { parseSunUrl } from '@noirx402/agent-sdk'
import { cardPin, relayConfigured, requestPayment, waitForPayment } from '@/services/paymentRelay'
import { PIN_MAX, PIN_MIN, pinRefusalText } from '@/lib/cardPin'
import { verifyTapPayment, tapRefusalMessage, rpcGetTransaction } from '@/services/tapPaymentCheck'
import { AppConfig } from '@/constants/config'

/** How long the phone listens for a card before giving up. */
const READ_TIMEOUT_MS = 10_000

export function MerchantPosScreen() {
  const router = useRouter()
  const { user, devices } = useAppStore()
  const [amount, setAmount] = useState('')
  const [paymentState, setPaymentState] = useState<'idle' | 'processing'>('idle')
  const [agentMode, setAgentMode] = useState(false)
  // Waiting for a card's owner to approve on their own phone (relay).
  const [awaitingOwner, setAwaitingOwner] = useState(false)
  /** Waiting in the payment escrow, e.g. '25.00 USDC and 3.00 XLM'; null when nothing is. */
  const [claimable, setClaimable] = useState<string | null>(null)
  const [claiming, setClaiming] = useState(false)
  const refreshClaimable = useCallback(async () => {
    if (!user?.stellarPublicKey) return
    try { setClaimable(await pendingToClaim(user.stellarPublicKey)) } catch { /* offline: keep the last value */ }
  }, [user?.stellarPublicKey])
  useEffect(() => { void refreshClaimable() }, [refreshClaimable])
  const [lastError, setLastError] = useState<string | null>(null)
  /** What the card is charged in. Picked before the tap; a card that pays in the other token is refused. */
  const [unit, setUnit] = useState<ChargeUnit>('USDC')
  // Set when a card linked here is short of money or fee XLM: offers the screen that fixes it.
  const [cardFix, setCardFix] = useState<{ id: string; mode: CardFix } | null>(null)
  const [pickUnit, setPickUnit] = useState(false)
  // Waiting for a card: cancellable until one is read; seconds left to show.
  const readCancelled = useRef(false)
  const [cardRead, setCardRead] = useState(false)
  const [secondsLeft, setSecondsLeft] = useState(0)
  const cancelRead = () => { readCancelled.current = true; void nfcService.cancelRead(); setPaymentState('idle') }

  // Card PIN: after the card is read, the cardholder types it on this phone,
  // like a shop's card terminal. handleTap waits for the answer (null = cancelled).
  const [pinFor, setPinFor] = useState<string | null>(null)
  const [pin, setPin] = useState('')
  const pinAnswer = useRef<((pin: string | null) => void) | null>(null)
  const askPin = (cardName: string) => new Promise<string | null>((resolve) => {
    pinAnswer.current = resolve
    setPin('')
    setPinFor(cardName)
  })
  const answerPin = (value: string | null) => {
    const resolve = pinAnswer.current
    pinAnswer.current = null
    setPinFor(null)
    setPin('')
    resolve?.(value)
  }
  useEffect(() => () => { pinAnswer.current?.(null) }, [])

  const value = keypadValueToNumber(amount)
  const amountCents = value * 100 // unrounded: amounts can have 7 decimals
  const amountStroops = toStroops(value)
  const isActive = amount !== '' && parseFloat(amount) > 0

  const handleTap = useCallback(async () => {
    if (amountStroops <= 0n) {
      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      }
      setLastError('Enter an amount greater than 0')
      return
    }

    readCancelled.current = false
    setCardRead(false)
    setSecondsLeft(READ_TIMEOUT_MS / 1000)
    setPaymentState('processing')
    setLastError(null)
    setCardFix(null)
    if (Platform.OS !== 'web') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    }

    let tag: NFCTag | null = null
    let scannedHash: string | null = null
    let localId: string | null = null
    try {
      // Read NFC tag
      tag = await nfcService.readTag(READ_TIMEOUT_MS)
      // Cancelled while waiting: back to the amount, no error.
      if (readCancelled.current) return

      if (!tag) {
        logger.debug('No NFC tag detected')
        if (Platform.OS !== 'web') {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
        }
        setLastError(await nfcService.noCardMessage())
        setPaymentState('idle')
        return
      }

      logger.debug('NFC tag detected:', tag.uid)
      setCardRead(true)
      const scanned = tag

      // Hash the UID
      const hashBytes = sha256(new TextEncoder().encode(scanned.uid))
      scannedHash = Buffer.from(hashBytes).toString('hex')

      logger.debug('Tag hash:', scannedHash)

      const linkedDevice = user ? devices.find((d) => d.deviceUidHash === scannedHash) : undefined
      let txHash: string | null = null

      if (linkedDevice?.agentPublicKey) {
        // A card linked on this phone checks its PIN right here.
        const pinState = await cardPin.status(scannedHash)
        if (pinState.locked) throw new Error(pinRefusalText({ ok: false, reason: 'locked' }))
        if (pinState.set) {
          const typed = await askPin(linkedDevice.label)
          if (typed === null) { setPaymentState('idle'); return }
          const c = await cardPin.check(scannedHash, typed)
          if (!c.ok) throw new Error(pinRefusalText(c))
        }
        setAgentMode(true)
        const paid = await payFromLinkedCard({ device: linkedDevice, unit, amountStroops, receiptTitle: 'Tap payment received' })
          .catch((e: any) => {
            if (e instanceof CardRefusedError && e.fix) setCardFix({ id: linkedDevice.id, mode: e.fix })
            throw e
          })
        if (Platform.OS !== 'web') Haptics.notificationAsync(paid.unconfirmed ? Haptics.NotificationFeedbackType.Warning : Haptics.NotificationFeedbackType.Success)
        setPaymentState('idle')
        setAmount('')
        openReceipt(router, paid.receipt, 'push')
        return
      } else {
        // Noir never signs for a card. A card linked on another phone pays
        // when its owner's phone signs: this phone sends a request signed
        // with its own wallet key through the relay, and waits.
        if (!relayConfigured()) {
          throw new Error(
            linkedDevice
              ? `${linkedDevice.label} has no agent key on this phone, so it can’t pay from here.`
              : 'This card isn’t linked to this wallet. Only cards linked on this phone can pay here.',
          )
        }
        const { walletService } = await import('@/services/wallet')
        const keys = await walletService.loadKeys()
        if (!keys?.stellarSecret) throw new Error('Unlock your wallet to take card payments.')
        // Charged only in the unit shown next to the amount: a card that pays
        // in another token is refused here, before any request goes out.
        const cardToken = await x402.cardToken(scannedHash, keys.stellarPublic)
        assertCardPaysIn(cardToken, unit)
        // The card pays straight into this wallet, so it must be able to hold the token.
        await ensureCanReceive(cardToken, keys)
        // The PIN is sealed to the card's agent key, which only its owner's phone holds.
        const policy = await x402.getAgentPolicy(scannedHash, keys.stellarPublic)
        if (!policy?.agent) throw new Error('This card has no payment authorization on Stellar, so it can’t pay.')
        const typed = await askPin(linkedDevice?.label ?? 'this card')
        if (typed === null) { setPaymentState('idle'); return }
        setAwaitingOwner(true)
        // Pending in Activity while the owner answers.
        localId = startLocalTx({
          merchantName: linkedDevice ? `Tap · ${linkedDevice.label}` : 'Tap Pay',
          amountCents,
          direction: 'in',
          deviceId: scannedHash,
          assetCode: unit,
        })
        const { id, signed } = await requestPayment({
          merchantSecret: keys.stellarSecret,
          deviceHash: scannedHash,
          amountStroops,
          asset: cardToken,
          label: user?.displayName || 'Noir merchant',
          sun: scanned.ndefUrl ? parseSunUrl(scanned.ndefUrl) ?? undefined : undefined,
          pin: { value: typed, agentPublicKey: policy.agent },
        })
        const r = await waitForPayment(id)
        if (r.status !== 'paid' || !r.txHash) {
          throw new Error(r.status === 'expired'
            ? 'The card’s phone didn’t answer within a minute. Nothing was paid.'
            : `Not paid: ${r.reason ?? 'the card’s owner declined.'}`)
        }
        // The hash comes from the payer's phone via the relay: check on-chain
        // that it really is this payment before saying it was received.
        const check = await verifyTapPayment(r.txHash, {
          escrowContract: AppConfig.stellar.paymentEscrowContract,
          recipient: keys.stellarPublic,
          asset: cardToken,
          amount: amountStroops,
          deviceHash: scannedHash,
          requestedAt: signed.request.createdAt,
          nonce: signed.request.nonce,
        }, { getTransaction: rpcGetTransaction })
        if (!check.ok) {
          logger.warn('Relayed payment did not check out:', check.reason, r.txHash)
          throw new Error(tapRefusalMessage(check.reason))
        }
        txHash = r.txHash
        void refreshClaimable()
      }

      if (txHash) {
        logger.debug('Payment received:', txHash)
        // verifyTapPayment only passes a SUCCESS transaction, which is in a
        // closed ledger: final on Stellar, so it shows as confirmed.
        if (localId) settleLocalTx(localId, { stellarTxHash: txHash, status: 'confirmed' })
        useAppStore.getState().addPendingTxHash(txHash)
        if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)

        setPaymentState('idle')
        setAmount('')
        openReceipt(router, {
          title: 'Tap payment received',
          amountCents: Number(amountStroops) / 100_000, // unrounded: the receipt shows every decimal
          assetCode: unit,
          direction: 'in',
          // Checked on-chain above: in a closed ledger, so final.
          status: 'confirmed',
          createdAt: new Date().toISOString(),
          hash: txHash,
          note: linkedDevice ? `Paid by ${linkedDevice.label}` : 'Paid by NFC card',
        }, 'push')
      }
    } catch (err: any) {
      logger.error('Payment error:', err)
      // Relay only: this phone submitted nothing and can't vouch for the payer's hash, so no entry stays.
      if (localId) dropLocalTx(localId)
      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      }
      setLastError(err?.message ?? 'The payment didn’t go through. Check Activity before you try again.')
      setPaymentState('idle')
    } finally {
      setAwaitingOwner(false)
      setAgentMode(false)
    }
  }, [amountCents, amountStroops, unit, user, devices, router, refreshClaimable])

  /** Collect tap payments the card owners' phones authorized into payment_escrow. */
  const handleClaim = useCallback(async () => {
    if (claiming || !claimable) return
    const ok = await popup.sign({
      title: `Claim ${claimable}?`,
      message: 'Moves card payments waiting in the payment escrow to your wallet.',
      icon: 'download-outline',
      details: [{ label: 'Amount', value: claimable, emphasis: true }],
      confirmLabel: 'Claim',
    })
    if (!ok) return
    setClaiming(true)
    try {
      const { walletService } = await import('@/services/wallet')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) throw new Error('Unlock your wallet first.')
      const hashes = await x402.claimPayments(keys.stellarSecret)
      hashes.split(',').forEach((h) => useAppStore.getState().addPendingTxHash(h))
      setClaimable(null)
      void refreshClaimable()
    } catch (e: any) {
      setLastError(humanizeStellarError(e))
    } finally {
      setClaiming(false)
    }
  }, [claiming, claimable, refreshClaimable])

  const { width: screenW, height: screenH } = useWindowDimensions()
  const pulseSize = Math.round(Math.min(220, screenW * 0.56, screenH * 0.28))
  const waitingForCard = paymentState === 'processing'
  const canCancel = waitingForCard && !cardRead
  // The phone's Back cancels a wait for the card instead of leaving the screen.
  useBackTo(canCancel, cancelRead)
  useBackTo(pinFor !== null, () => answerPin(null))
  useEffect(() => {
    if (!canCancel) return
    const t = setInterval(() => setSecondsLeft((n) => Math.max(0, n - 1)), 1000)
    return () => clearInterval(t)
  }, [canCancel])
  const unitLabel = `${keypadValueToNumber(amount) ? amount : '0'} ${unit}`

  if (pinFor !== null) {
    const pinOk = pin.length >= PIN_MIN
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Enter PIN" onBackPress={() => answerPin(null)} />
        <View style={styles.waitArea}>
          <AmountText value={amount} size={40} asset={unit} />
          <Text style={styles.waitTitle} accessibilityRole="header">Cardholder, enter your PIN</Text>
          <Text style={styles.hint}>{`For ${pinFor}. Hand the phone to the cardholder.`}</Text>
          <View
            style={styles.pinDots}
            accessible
            accessibilityLabel={`${pin.length} of ${PIN_MAX} digits entered`}
            accessibilityLiveRegion="polite"
          >
            {Array.from({ length: PIN_MAX }, (_, i) => (
              <View key={i} style={[styles.pinDot, i < pin.length && styles.pinDotFilled, i >= PIN_MIN && i >= pin.length && styles.pinDotOptional]} />
            ))}
          </View>
        </View>
        <NumericKeypad value={pin} onChangeValue={(v) => setPin(v.replace(/\D/g, '').slice(0, PIN_MAX))} maxDigits={PIN_MAX} />
        <View style={styles.footer}>
          <Button
            label={pinOk ? `Pay ${unitLabel}` : `Enter ${PIN_MIN} to ${PIN_MAX} digits`}
            onPress={() => answerPin(pin)}
            disabled={!pinOk}
            icon="lock-closed"
            fullWidth
            accessibilityLabel={`Pay ${unitLabel} with this PIN`}
          />
        </View>
      </SafeAreaView>
    )
  }

  if (waitingForCard) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Charge" onBackPress={canCancel ? cancelRead : undefined} />
        <View style={styles.waitArea}>
          <AmountText value={amount} size={40} asset={unit} />
          <NfcScanPulse size={pulseSize} />
          <Text style={styles.waitTitle} accessibilityRole="header" accessibilityLiveRegion="polite">
            {awaitingOwner
              ? 'Checking the PIN and confirming the payment'
              : cardRead
                ? (agentMode ? 'Card read. Signing the payment…' : 'Card read. Checking it…')
                : 'Ask them to hold their card to the top of your phone'}
          </Text>
          <Text style={styles.hint}>
            {canCancel
              ? `Keep this screen open. Stops waiting in 0:${String(secondsLeft).padStart(2, '0')}.`
              : awaitingOwner ? 'The card owner’s phone checks the PIN and pays. Stellar then confirms it here. This takes up to a minute.' : 'Don’t move the card yet.'}
          </Text>
        </View>
        <View style={styles.footer}>
          {canCancel ? <Button label="Cancel" variant="gray" onPress={cancelRead} fullWidth /> : null}
        </View>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Charge" onBackPress={() => (pickUnit ? setPickUnit(false) : router.back())} />
      <View style={styles.amountArea}>
        <AssetChip code={unit} asset={unit === 'XLM' ? 'native' : requestAsset(unit)} onPress={() => setPickUnit((v) => !v)} />
        {pickUnit ? (
          <ListSection first style={styles.unitList}>
            {CHARGE_UNITS.map((o, i) => (
              <ListRow
                key={o.value}
                iconNode={<TokenIcon asset={o.value === 'XLM' ? 'native' : requestAsset(o.value)} size={30} />}
                title={o.label}
                subtitle="Charged from the card’s tap balance"
                right={o.value === unit ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : undefined}
                last={i === CHARGE_UNITS.length - 1}
                onPress={() => { setLastError(null); setCardFix(null); setUnit(o.value); setPickUnit(false) }}
                accessibilityLabel={`Charge in ${o.label}${o.value === unit ? ', selected' : ''}`}
              />
            ))}
          </ListSection>
        ) : (
          <>
            <AmountText value={amount} size={56} asset={unit} />
            <Text style={styles.hint}>Paid from the card’s tap balance</Text>
          </>
        )}
        {lastError ? <ErrorMessage message={lastError} variant="inline" /> : null}
        {cardFix ? (
          <TextAction label={CARD_FIX_LABEL[cardFix.mode]} icon="add" onPress={() => router.push({ pathname: '/agent-fund/[id]', params: cardFix })} />
        ) : null}
      </View>
      {claimable ? (
        <Group style={styles.claim}>
          <GroupRow
            icon="download-outline"
            title={`${claimable} to claim`}
            subtitle={claiming ? 'Claiming…' : 'Card payments held in the payment escrow'}
            chevron
            last
            onPress={handleClaim}
          />
        </Group>
      ) : null}
      <NumericKeypad value={amount} onChangeValue={(v) => { setPickUnit(false); setLastError(null); setCardFix(null); setAmount(v) }} maxDigits={8} allowDecimal />
      <View style={styles.footer}>
        <Button
          label={isActive ? `Charge ${unitLabel}` : 'Enter an amount'}
          onPress={handleTap}
          disabled={!isActive}
          icon="radio"
          fullWidth
          accessibilityLabel="Tap NFC card to take payment"
        />
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  amountArea: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, paddingHorizontal: Layout.gutter },
  unitList: { alignSelf: 'stretch' },
  hint: { ...Type.subhead, textAlign: 'center', maxWidth: 320 },
  waitArea: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md, paddingHorizontal: Layout.gutter },
  waitTitle: { ...Type.title2, textAlign: 'center', maxWidth: 320 },
  claim: { marginTop: 0, marginHorizontal: Layout.gutter, marginBottom: Spacing.sm },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
  pinDots: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.sm },
  pinDot: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: Colors.gold },
  pinDotFilled: { backgroundColor: Colors.gold },
  pinDotOptional: { opacity: 0.4 },
})
