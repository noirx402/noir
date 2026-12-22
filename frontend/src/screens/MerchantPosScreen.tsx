import { useState, useCallback, useEffect } from 'react'
import { View, Text, StyleSheet, ScrollView, Platform, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import * as Haptics from 'expo-haptics'
import { sha256 } from '@noble/hashes/sha2.js'
import { Buffer } from 'buffer'
import { useAppStore } from '@/store/useAppStore'
import { NFCTag } from '@/types'
import { nfcService } from '@/services/nfc'
import { x402, tokenLabel, assetOfToken } from '@/domain/x402'
import { stellarService } from '@/services/stellar-service'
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
import { sendXlm } from '@/lib/sendPayment'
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
  const [claimable, setClaimable] = useState(0)
  const [claiming, setClaiming] = useState(false)
  const refreshClaimable = useCallback(async () => {
    if (!user?.stellarPublicKey) return
    try { setClaimable(await x402.getPendingBalance(user.stellarPublicKey)) } catch { /* offline: keep the last value */ }
  }, [user?.stellarPublicKey])
  useEffect(() => { void refreshClaimable() }, [refreshClaimable])
  const [lastError, setLastError] = useState<string | null>(null)
  // Receive = tap the payer's card; Send = tap the recipient's card;
  // QR = show a payment-request QR for the amount.
  const [mode, setMode] = useState<TapMode>('receive')
  const [showQr, setShowQr] = useState(false)
  const [sendState, setSendState] = useState<'idle' | 'scanning' | 'resolving' | 'sending'>('idle')
  const balance = useAppStore((st) => st.balance)

  const amountCents = Math.round(parseFloat(amount) * 100) || 0
  const isActive = amount !== '' && parseFloat(amount) > 0

  const handleTap = useCallback(async () => {
    if (amountCents <= 0) {
      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      }
      setLastError('Enter an amount greater than 0')
      return
    }

    setPaymentState('processing')
    setLastError(null)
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
      let chargedUnit = 'XLM'
      // Pending in Activity (wallet and the card) while the payment goes through.
      localId = startLocalTx({
        merchantName: linkedDevice ? `Tap · ${linkedDevice.label}` : 'Tap Pay',
        merchantId: linkedDevice?.agentPublicKey,
        amountCents,
        direction: 'in',
        deviceId: scannedHash,
      })

      if (linkedDevice?.agentPublicKey) {
        logger.debug('Paying from agent wallet')
        setAgentMode(true)
        // Never fall back to agent 1 — that paid from the wrong card.
        const agentIndex = await x402.resolveAgentIndex(scannedHash, linkedDevice.agentPublicKey)
        if (agentIndex == null) throw new Error(`${linkedDevice.label}’s agent key isn’t on this phone, so it can’t pay from here.`)
        const result = await x402.payWithAgent({
          agentIndex,
          destination: user?.stellarPublicKey || '',
          amount: (parseFloat(amount)).toFixed(7),
        })
        if ('error' in result) throw new Error(result.error)
        txHash = result.hash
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
        setAwaitingOwner(true)
        // Charge in the card's own token (USDC for new cards): its contract
        // refuses any other.
        const cardToken = await x402.cardToken(scannedHash, keys.stellarPublic)
        chargedUnit = tokenLabel(cardToken)
        // The card pays straight into this wallet, so it must be able to hold
        // the token: a USDC card needs a USDC trustline here, or the payment
        // reverts. Add it now (0.5 XLM reserve) rather than fail the tap.
        const asset = assetOfToken(cardToken)
        if (asset && asset !== 'native') {
          const bal = await stellarService.getBalance(keys.stellarPublic)
          if (!bal.tokens?.some((t) => t.code === asset.code && t.issuer === asset.issuer)) {
            const added = await stellarService.changeTrust({ sourceSecret: keys.stellarSecret, code: asset.code, issuer: asset.issuer })
            if ('error' in added) throw new Error(`This card pays in ${asset.code}. Add ${asset.code} to your wallet to receive it (${added.error}).`)
          }
        }
        const amountStroops = BigInt(Math.round(parseFloat(amount) * 10_000_000))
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
        settleLocalTx(localId, { stellarTxHash: txHash })
        useAppStore.getState().addPendingTxHash(txHash)
        if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)

        setPaymentState('idle')
        setAmount('')
        setAgentMode(false)
        openReceipt(router, {
          title: 'Tap payment received',
          amountCents,
          assetCode: chargedUnit,
          direction: 'in',
          // Submitted, not yet final — the receipt says so honestly.
          status: 'pending',
          createdAt: new Date().toISOString(),
          counterpartyLabel: 'From',
          counterparty: linkedDevice?.agentPublicKey,
          hash: txHash,
          note: linkedDevice ? `Paid by ${linkedDevice.label}` : 'Paid by NFC card',
        }, 'push')
      }
    } catch (err: any) {
      logger.error('Payment error:', err)
      // Nothing was submitted, so drop the in-flight entry rather than show it as failed.
      if (localId) dropLocalTx(localId)
      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      }
      setLastError(err?.message ?? 'The payment didn’t go through. Check Activity before you try again.')
      setPaymentState('idle')
    } finally {
      setAwaitingOwner(false)
    }
  }, [amount, amountCents, user, devices, router, refreshClaimable])

  /** Collect tap payments the card owners' phones authorized into payment_escrow. */
  const handleClaim = useCallback(async () => {
    if (claiming || claimable <= 0) return
    const ok = await popup.sign({
      title: `Claim ${formatAmount(Math.round(claimable * 100))} XLM?`,
      message: 'Moves card payments waiting in the payment escrow to your wallet.',
      icon: 'download-outline',
      details: [{ label: 'Amount', value: `${formatAmount(Math.round(claimable * 100))} XLM`, emphasis: true }],
      confirmLabel: 'Claim',
    })
    if (!ok) return
    setClaiming(true)
    try {
      const { walletService } = await import('@/services/wallet')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) throw new Error('Unlock your wallet first.')
      const hash = await x402.claimPayments(keys.stellarSecret)
      useAppStore.getState().addPendingTxHash(hash)
      setClaimable(0)
    } catch (e: any) {
      setLastError(humanizeStellarError(e))
    } finally {
      setClaiming(false)
    }
  }, [claiming, claimable])

  /** Send mode: tap the recipient's card, sign in a sheet, pay its owner. */
  const handleTapSend = async () => {
    const value = parseFloat(amount) || 0
    if (value <= 0 || !user?.stellarPublicKey) return
    const spendable = spendableBalance(balance.xlm, balance.subentryCount ?? 0)
    if (value > spendable) {
      setLastError(`You can send at most ${toStellarAmount(spendable)} XLM after the network reserve.`)
      return
    }
    setLastError(null)
    setSendState('scanning')
    try {
      const card = await readCardHash()
      if (!card) {
        setLastError(await nfcService.noCardMessage())
        return
      }
      setSendState('resolving')
      const to = await resolveCardRecipient(card.hash, devices, user.stellarPublicKey)
      setSendState('idle')
      const short = `${to.address.slice(0, 6)}…${to.address.slice(-6)}`
      const ok = await popup.sign({
        title: `Send ${toStellarAmount(value)} XLM?`,
        message: 'Stellar payments are final.',
        details: [
          { label: 'To', value: to.label },
          { label: 'Address', value: short, mono: true },
          { label: 'Total', value: `${toStellarAmount(value + BASE_FEE_XLM)} XLM`, emphasis: true },
        ],
        confirmLabel: 'Sign & send',
      })
      if (!ok) return
      setSendState('sending')
      const hash = await sendXlm({ destination: to.address, amountXlm: value, label: `Sent · ${to.label}` })
      if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setAmount('')
      openReceipt(router, {
        title: 'Sent XLM',
        amountCents: Math.round(value * 100),
        assetCode: 'XLM',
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
  }

  const value = parseFloat(amount) || 0
  const { width: screenW, height: screenH } = useWindowDimensions()
  // Fits between the amount and the keypad on a 360×785 phone; bigger phones get up to 160.
  const pulseSize = Math.round(Math.min(160, screenW * 0.4, screenH * 0.18))
  const waitingForCard = mode === 'receive' && paymentState === 'processing'
  const hint = mode === 'receive'
    // The amount is entered as XLM, but a card linked elsewhere is charged in its own token.
    ? `Tap the payer’s card to take this amount.${relayConfigured() ? ' A card from another wallet may pay it in USDC.' : ''}`
    : mode === 'send'
      ? 'Tap the recipient’s card to pay its owner.'
      : 'Show a QR code the payer scans with any Stellar wallet.'

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Tap to pay" onBackPress={() => router.back()} />
      <Segmented
        value={mode}
        onChange={switchMode}
        options={[{ value: 'receive', label: 'Receive' }, { value: 'send', label: 'Send' }, { value: 'qr', label: 'QR' }]}
        style={styles.segment}
      />

      {mode === 'qr' && showQr && user?.stellarPublicKey ? (
        <ScrollView contentContainerStyle={styles.qrArea}>
          <PaymentRequestQr
            address={user.stellarPublicKey}
            amountXlm={value}
            onPaid={(p) => {
              if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
              setShowQr(false)
              setAmount('')
              openReceipt(router, {
                title: 'QR payment received',
                amountCents: Math.round(p.amountXlm * 100),
                assetCode: 'XLM',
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
            <AmountText value={amount} size={waitingForCard ? 40 : 52} />
            <Text style={styles.hint} accessibilityLiveRegion="polite">{waitingForCard ? (awaitingOwner ? 'Waiting for the card’s owner to approve' : 'Hold the card to the back of the phone') : hint}</Text>
            {lastError ? <ErrorMessage message={lastError} variant="inline" /> : null}
          </View>
          {claimable > 0 ? (
            <Group style={styles.claim}>
              <GroupRow
                icon="download-outline"
                title={`${formatAmount(Math.round(claimable * 100))} XLM to claim`}
                subtitle={claiming ? 'Claiming…' : 'Card payments held in the payment escrow'}
                chevron
                last
                onPress={handleClaim}
              />
            </Group>
          ) : null}
          <NumericKeypad value={amount} onChangeValue={(v) => { setLastError(null); setAmount(v) }} maxDigits={8} />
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
              <Button label="Show QR code" icon="qr-code-outline" onPress={() => setShowQr(true)} disabled={!isActive} fullWidth />
            )}
          </View>
        </>
      )}

      <ProcessingOverlay
        visible={sendState !== 'idle'}
        variant={sendState === 'scanning' ? 'nfc' : 'verify'}
        title={sendState === 'scanning' ? 'Hold their card to your phone' : sendState === 'resolving' ? 'Finding the card’s owner' : `Sending ${formatAmount(Math.round(value * 100))} XLM`}
        subtitle={sendState === 'sending' ? 'Submitting to Stellar' : `Sending ${formatAmount(Math.round(value * 100))} XLM`}
        steps={[
          { label: sendState === 'scanning' ? 'Waiting for card' : 'Card detected', state: sendState === 'scanning' ? 'active' : 'done' },
          { label: 'Looking up the owner on Stellar', state: sendState === 'resolving' ? 'active' : sendState === 'sending' ? 'done' : 'pending' },
          { label: 'Signed & sent', state: sendState === 'sending' ? 'active' : 'pending' },
        ]}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  amountArea: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, paddingHorizontal: Layout.gutter },
  segment: { marginHorizontal: Layout.gutter, marginTop: Spacing.xs },
  qrArea: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md, paddingVertical: Spacing.lg, paddingHorizontal: Layout.gutter },
  hint: { ...Type.subhead, textAlign: 'center', maxWidth: 320 },
  claim: { marginTop: 0, marginHorizontal: Layout.gutter, marginBottom: Spacing.sm },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
