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
import { CARD_FIX_LABEL, CHARGE_UNITS, CardRefusedError, assertCardPaysIn, ensureCanReceive, payFromLinkedCard, pendingToClaim, requestAsset, toStroops, walletAccepts, type CardFix, type ChargeUnit } from '@/lib/linkedCardPayment'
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
import { AmountText } from '@/screens/SendScreen'
import { Segmented } from '@/components/ui/Segmented'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { PaymentRequestQr } from '@/components/flow/PaymentRequestQr'
import { TextAction } from '@/components/ui/List'
import { popup } from '@/components/popup/Popup'
import { readCardHash, resolveCardRecipient } from '@/lib/cardTap'
import { sendToken, sendXlm } from '@/lib/sendPayment'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { spendableBalance, toStellarAmount, BASE_FEE_XLM } from '@/lib/stellarAccount'
import { formatAmount } from '@/lib/txFormat'
import { parseSunUrl } from '@noirx402/agent-sdk'
import { relayConfigured, requestPayment, waitForPayment } from '@/services/paymentRelay'
import { verifyTapPayment, tapRefusalMessage, rpcGetTransaction } from '@/services/tapPaymentCheck'
import { AppConfig } from '@/constants/config'

type TapMode = 'receive' | 'send' | 'qr'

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
  // Receive = tap the payer's card; Send = tap the recipient's card;
  // QR = show a payment-request QR for the amount.
  const [mode, setMode] = useState<TapMode>('receive')
  const [showQr, setShowQr] = useState(false)
  const [sendState, setSendState] = useState<'idle' | 'scanning' | 'resolving' | 'sending'>('idle')
  const sendCancelled = useRef(false)
  const cancelSendScan = () => { sendCancelled.current = true; void nfcService.cancelRead(); setSendState('idle') }
  const balance = useAppStore((st) => st.balance)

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
      tag = await nfcService.readTag(10000) // 10 second timeout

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
      const scanned = tag

      // Hash the UID
      const hashBytes = sha256(new TextEncoder().encode(scanned.uid))
      scannedHash = Buffer.from(hashBytes).toString('hex')

      logger.debug('Tag hash:', scannedHash)

      const linkedDevice = user ? devices.find((d) => d.deviceUidHash === scannedHash) : undefined
      let txHash: string | null = null

      if (linkedDevice?.agentPublicKey) {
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
        })
        const r = await waitForPayment(id)
        if (r.status !== 'paid' || !r.txHash) {
          throw new Error(r.status === 'expired'
            ? 'The card’s owner didn’t answer within a minute. Nothing was paid.'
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
        }, { getTransaction: rpcGetTransaction })
        if (!check.ok) {
          logger.warn('Relayed payment did not check out:', check.reason, r.txHash)
          throw new Error(tapRefusalMessage(check.reason))
        }
        txHash = r.txHash
        void refreshClaimable()
      }

      if (txHash) {
        logger.debug('Payment queued:', txHash)
        // Hash attached; txMonitor flips it to confirmed when the ledger closes.
        if (localId) settleLocalTx(localId, { stellarTxHash: txHash })
        useAppStore.getState().addPendingTxHash(txHash)
        if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)

        setPaymentState('idle')
        setAmount('')
        openReceipt(router, {
          title: 'Tap payment received',
          amountCents: Number(amountStroops) / 100_000, // unrounded: the receipt shows every decimal
          assetCode: unit,
          direction: 'in',
          // Submitted, not yet final — the receipt says so honestly.
          status: 'pending',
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

  /** Send mode: tap the recipient's card, sign in a sheet, pay its owner. */
  const handleTapSend = async () => {
    if (value <= 0 || !user?.stellarPublicKey) return
    const asset = requestAsset(unit)
    const held = asset.issuer ? balance.tokens?.find((t) => t.code === asset.code && t.issuer === asset.issuer) : undefined
    const spendable = asset.issuer
      ? Math.max(0, Number(held?.balance ?? 0) - Number(held?.sellingLiabilities ?? 0))
      : spendableBalance(balance.xlm, balance.subentryCount ?? 0)
    if (value > spendable) {
      setLastError(asset.issuer
        ? `You have ${toStellarAmount(spendable)} ${unit}. Swap or add more first.`
        : `You can send at most ${toStellarAmount(spendable)} XLM after the network reserve.`)
      return
    }
    setLastError(null)
    sendCancelled.current = false
    setSendState('scanning')
    try {
      const card = await readCardHash()
      if (sendCancelled.current) return
      if (!card) {
        setLastError(await nfcService.noCardMessage())
        return
      }
      setSendState('resolving')
      const to = await resolveCardRecipient(card.hash, devices, user.stellarPublicKey)
      setSendState('idle')
      const ok = await popup.sign({
        title: `Send ${toStellarAmount(value)} ${unit}?`,
        message: 'Stellar payments are final.',
        details: [
          { label: 'To', value: to.label },
          { label: 'Address', value: to.address, mono: true },
          { label: 'Total', value: asset.issuer ? `${toStellarAmount(value)} ${unit} + ${toStellarAmount(BASE_FEE_XLM)} XLM fee` : `${toStellarAmount(value + BASE_FEE_XLM)} XLM`, emphasis: true },
        ],
        confirmLabel: 'Sign & send',
      })
      if (!ok) return
      setSendState('sending')
      const label = `Sent · ${to.label}`
      const hash = asset.issuer
        ? await sendToken({ destination: to.address, code: asset.code, issuer: asset.issuer, amount: toStellarAmount(value), label })
        : await sendXlm({ destination: to.address, amountXlm: value, label })
      if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setAmount('')
      openReceipt(router, {
        title: `Sent ${unit}`,
        amountCents: value * 100,
        assetCode: unit,
        direction: 'out',
        status: 'confirmed',
        createdAt: new Date().toISOString(),
        counterpartyLabel: 'To',
        counterparty: to.address,
        hash,
        note: `Paid by tapping ${to.label === 'Card owner' ? 'their card' : to.label}`,
      }, 'push')
    } catch (e: any) {
      if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      setLastError(humanizeStellarError(e))
    } finally {
      setSendState('idle')
    }
  }

  const switchMode = (m: TapMode) => {
    setMode(m)
    setShowQr(false)
    setLastError(null)
    setCardFix(null)
  }

  const { width: screenW, height: screenH } = useWindowDimensions()
  // Fits between the amount and the keypad on a 360×785 phone; bigger phones get up to 160.
  const pulseSize = Math.round(Math.min(160, screenW * 0.4, screenH * 0.18))
  const qrReady = walletAccepts(unit, balance.tokens)
  // The QR is a step after the amount: Back returns to the amount, still typed in.
  const onQr = mode === 'qr' && showQr
  useBackTo(onQr, () => setShowQr(false))
  const waitingForCard = mode === 'receive' && paymentState === 'processing'
  const hint = mode === 'receive'
    ? 'Tap the payer’s card to take this amount from its tap balance.'
    : mode === 'send'
      ? 'Tap the recipient’s card to pay its owner.'
      : 'Show a QR code the payer scans with any Stellar wallet.'

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Tap to pay" onBackPress={() => (onQr ? setShowQr(false) : router.back())} />
      <Segmented
        value={mode}
        onChange={switchMode}
        options={[{ value: 'receive', label: 'Receive' }, { value: 'send', label: 'Send' }, { value: 'qr', label: 'QR' }]}
        style={styles.segment}
      />

      {onQr && user?.stellarPublicKey ? (
        <ScrollView contentContainerStyle={styles.qrArea}>
          <PaymentRequestQr
            address={user.stellarPublicKey}
            amount={value}
            asset={requestAsset(unit)}
            onPaid={(p) => {
              if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
              setShowQr(false)
              setAmount('')
              openReceipt(router, {
                title: 'QR payment received',
                amountCents: p.amount * 100,
                assetCode: unit,
                direction: 'in',
                status: 'confirmed',
                createdAt: new Date().toISOString(),
                counterpartyLabel: 'From',
                counterparty: p.from,
                hash: p.hash,
                note: 'Paid by QR',
              }, 'push')
            }}
          />
          <TextAction label="Change amount" icon="create-outline" onPress={() => setShowQr(false)} />
        </ScrollView>
      ) : (
        <>
          <View style={styles.amountArea}>
            {/* While the phone waits for the card, the radar sits centred above the amount. */}
            {waitingForCard ? <NfcScanPulse size={pulseSize} /> : null}
            <AmountText value={amount} size={waitingForCard ? 40 : 52} asset={unit} />
            {!waitingForCard ? (
              <Segmented value={unit} onChange={(u) => { setLastError(null); setCardFix(null); setUnit(u) }} options={CHARGE_UNITS} style={styles.unit} />
            ) : null}
            <Text style={styles.hint} accessibilityLiveRegion="polite">{waitingForCard ? (awaitingOwner ? 'Waiting for the card’s owner to approve' : 'Hold the card to the back of the phone') : hint}</Text>
            {lastError ? <ErrorMessage message={lastError} variant="inline" /> : null}
            {mode === 'qr' && !qrReady ? (
              <TextAction label={`Add ${unit} to receive it`} icon="add" onPress={() => router.push('/token/add')} />
            ) : null}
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
          <NumericKeypad value={amount} // The amount can't change once the card is being charged.
            onChangeValue={(v) => { if (waitingForCard) return; setLastError(null); setCardFix(null); setAmount(v) }} maxDigits={8} allowDecimal />
          <View style={styles.footer}>
            {mode === 'receive' ? (
              <Button
                label={paymentState === 'processing' ? (awaitingOwner ? 'Waiting for the card’s owner…' : agentMode ? 'Agent signing…' : 'Processing…') : 'Tap card to charge'}
                onPress={handleTap}
                disabled={!isActive || paymentState === 'processing'}
                loading={paymentState === 'processing'}
                icon="radio"
                fullWidth
                accessibilityLabel="Tap NFC card to take payment"
              />
            ) : mode === 'send' ? (
              <Button label="Tap card to pay" icon="radio" onPress={handleTapSend} disabled={!isActive || sendState !== 'idle'} fullWidth />
            ) : (
              <Button label="Show QR code" icon="qr-code-outline" onPress={() => setShowQr(true)} disabled={!isActive || !qrReady} fullWidth />
            )}
          </View>
        </>
      )}

      <ProcessingOverlay
        visible={sendState !== 'idle'}
        variant={sendState === 'scanning' ? 'nfc' : 'verify'}
        title={sendState === 'scanning' ? 'Hold their card to your phone' : sendState === 'resolving' ? 'Finding the card’s owner' : `Sending ${toStellarAmount(value)} ${unit}`}
        subtitle={sendState === 'sending' ? 'Submitting to Stellar' : `Sending ${toStellarAmount(value)} ${unit}`}
        steps={[
          { label: sendState === 'scanning' ? 'Waiting for card' : 'Card detected', state: sendState === 'scanning' ? 'active' : 'done' },
          { label: 'Looking up the owner on Stellar', state: sendState === 'resolving' ? 'active' : sendState === 'sending' ? 'done' : 'pending' },
          { label: 'Signed & sent', state: sendState === 'sending' ? 'active' : 'pending' },
        ]}
        onCancel={sendState === 'scanning' ? cancelSendScan : undefined}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  amountArea: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, paddingHorizontal: Layout.gutter },
  segment: { marginHorizontal: Layout.gutter, marginTop: Spacing.xs },
  qrArea: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md, paddingVertical: Spacing.lg, paddingHorizontal: Layout.gutter },
  unit: { alignSelf: 'stretch' },
  hint: { ...Type.subhead, textAlign: 'center', maxWidth: 320 },
  claim: { marginTop: 0, marginHorizontal: Layout.gutter, marginBottom: Spacing.sm },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
