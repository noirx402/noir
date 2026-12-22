import { useState, useCallback, useRef } from 'react'
import { View, Text, StyleSheet, ScrollView, Share, Platform, useWindowDimensions } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { buildPaymentRequestUri } from '@/lib/paymentQr'
import QRCode from 'react-native-qrcode-svg'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { sha256 } from '@noble/hashes/sha2.js'
import { Buffer } from 'buffer'
import { Colors, Spacing, Fonts, Type, Layout } from '@/constants/theme'
import { Toast } from '@/components/Toast'
import { useAppStore } from '@/store/useAppStore'
import { nfcService } from '@/services/nfc'
import { refreshStoredBalance } from '@/lib/refreshBalance'
import { stellarService } from '@/services/stellar-service'
import { logger } from '@/lib/logger'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { useBackTo } from '@/hooks/useBackTo'
import { AmountEntry } from '@/components/flow/AmountEntry'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { keypadValueToNumber } from '@/lib/keypadInput'
import { openReceipt } from '@/lib/receipt'
import { CARD_FIX_LABEL, CHARGE_UNITS, CardRefusedError, payFromLinkedCard, requestAsset, toStroops, walletAccepts, type CardFix, type ChargeUnit } from '@/lib/linkedCardPayment'
import { exactAmount, shortAddr, groupAddress } from '@/screens/SendScreen'
import { ErrorState } from '@/components/ui/ErrorState'
import { ScreenHeader } from '@/components/ScreenHeader'
import { TextAction } from '@/components/ui/List'
import { Button } from '@/components/Button'
import { Segmented } from '@/components/ui/Segmented'
import { PaymentRequestQr } from '@/components/flow/PaymentRequestQr'

type ReceiveMode = 'address' | 'nfc' | 'qr'

export function ReceiveScreen() {
  const router = useRouter()
  const params = useLocalSearchParams<{ asset?: string }>()
  const { user, balance, devices } = useAppStore()
  const network = useAppStore((s) => s.network)
  const { width: windowWidth } = useWindowDimensions()
  // QR fits a 360dp phone with gutters + the white card's padding; caps at 220.
  const qrSize = Math.min(220, Math.max(160, windowWidth - Layout.gutter * 2 - Spacing.md * 2 - 64))
  // Opened from a token's page: the address QR asks for that token.
  const token = params.asset ? balance.tokens?.find((t) => `${t.code}:${t.issuer}` === params.asset) : undefined
  const [mode, setMode] = useState<ReceiveMode>('address')
  const [showQr, setShowQr] = useState(false)
  const [amount, setAmount] = useState('')
  const [nfcState, setNfcState] = useState<'idle' | 'scanning' | 'processing'>('idle')
  const [nfcError, setNfcError] = useState('')
  const [notLinked, setNotLinked] = useState(false)
  /** What the card is charged in. Picked before the tap; a card that pays in the other token is refused. */
  const [unit, setUnit] = useState<ChargeUnit>('USDC')
  // The QR asks for one token: USDC when this wallet can hold it.
  const [qrUnit, setQrUnit] = useState<ChargeUnit>(() => (walletAccepts('USDC', balance.tokens) ? 'USDC' : 'XLM'))
  const qrReady = walletAccepts(qrUnit, balance.tokens)
  // Set when the card is short of money or fee XLM: offers the screen that fixes it.
  const [cardFix, setCardFix] = useState<{ id: string; mode: CardFix } | null>(null)
  const [toast, setToast] = useState<{ visible: boolean; type: 'success' | 'info'; title: string; message?: string }>({
    visible: false,
    type: 'success',
    title: '',
  })

  const address = user?.stellarPublicKey ?? ''
  const balanceAmount = balance.xlm

  const amountUnits = keypadValueToNumber(amount)

  const copyAddress = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    await Clipboard.setStringAsync(address)
    setToast({ visible: true, type: 'success', title: 'Address copied', message: 'Your Stellar address is on the clipboard.' })
  }

  const shareAddress = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    await Share.share({ message: token ? `Send ${token.code} to me on Noir: ${address}` : `My Stellar address: ${address}` })
  }

  const nfcCancelled = useRef(false)
  const cancelNfc = () => { nfcCancelled.current = true; void nfcService.cancelRead(); setNfcState('idle') }

  const handleNfcReceive = useCallback(async () => {
    if (amountUnits <= 0) return
    nfcCancelled.current = false
    const fail = (msg: string, linkHint = false, fix: typeof cardFix = null) => {
      setNfcState('idle')
      setNfcError(msg)
      setNotLinked(linkHint)
      setCardFix(fix)
      if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
    }

    setNfcState('scanning')
    setNfcError('')
    setNotLinked(false)
    setCardFix(null)
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)

    try {
      const tag = await nfcService.readTag(10000)
      if (nfcCancelled.current) return

      if (!tag?.uid) {
        fail(await nfcService.noCardMessage())
        return
      }

      if (__DEV__) logger.debug('[Receive NFC] tag detected:', tag.uid)
      setNfcState('processing')

      const hashBytes = sha256(new TextEncoder().encode(tag.uid))
      const scannedHash = Buffer.from(hashBytes).toString('hex')

      const linkedDevice = devices.find((d) => d.deviceUidHash === scannedHash)
      if (!linkedDevice?.agentPublicKey) {
        fail('This card isn’t linked to an agent on this phone yet.', true)
        return
      }
      const paid = await payFromLinkedCard({
        device: linkedDevice,
        unit,
        amountStroops: toStroops(amountUnits),
        receiptTitle: 'NFC payment received',
      }).catch((e: any) => {
        fail(e.message, false, e instanceof CardRefusedError && e.fix ? { id: linkedDevice.id, mode: e.fix } : null)
        return null
      })
      if (!paid) return

      // Refresh the wallet balance in the background — the receipt shouldn't wait on it.
      // A failed read keeps the last known balance rather than writing 0.
      if (user?.stellarPublicKey) void refreshStoredBalance(user.stellarPublicKey)

      setNfcState('idle')
      setAmount('')
      openReceipt(router, paid.receipt, 'push')
    } catch (e: any) {
      logger.error('[Receive NFC] error:', e?.message)
      fail(humanizeStellarError(e) || 'NFC receive failed')
    }
  }, [amountUnits, unit, devices, user, router])

  const resetNfc = () => {
    setNfcState('idle')
    setNfcError('')
    setNotLinked(false)
    setCardFix(null)
  }

  // The active account's label (kept in step by services/accounts.ts).
  const name = user?.displayName?.trim() || 'My wallet'

  // The QR is a step after the amount: Back returns to the amount, still typed in.
  const onQr = mode === 'qr' && showQr
  useBackTo(onQr, () => setShowQr(false))

  // Never show an address or a QR that isn't this wallet's.
  if (!address) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Receive" onBackPress={() => router.back()} />
        <ErrorState
          icon="wallet-outline"
          tone="neutral"
          title="No wallet on this phone yet"
          message="Create or import a wallet first, then you can receive here."
          primary={{ label: 'Go back', onPress: () => router.back() }}
        />
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Receive" onBackPress={() => (onQr ? setShowQr(false) : router.back())} />
      <Segmented
        value={mode}
        onChange={(m) => { resetNfc(); setShowQr(false); setMode(m) }}
        options={[{ value: 'address', label: 'Address' }, { value: 'nfc', label: 'NFC tap' }, { value: 'qr', label: 'QR' }]}
        style={styles.segment}
      />

      {mode === 'address' && (
        <>
          <ScrollView contentContainerStyle={styles.addressArea} showsVerticalScrollIndicator={false}>
            <Text style={styles.walletName} numberOfLines={1}>{name}</Text>
            <View style={styles.qrCard}>
              <QRCode value={token ? buildPaymentRequestUri({ destination: address, asset: { code: token.code, issuer: token.issuer }, networkPassphrase: stellarService.passphrase }) : address} size={qrSize} backgroundColor={Colors.white} color={Colors.black} />
            </View>
            <PressableScale style={styles.addressBox} onPress={copyAddress} accessibilityRole="button" accessibilityLabel={`Your address ${address}. Copy`}>
              <Text style={styles.fullAddress}>{groupAddress(address)}</Text>
            </PressableScale>
            <View style={styles.netNote}>
              <Ionicons name="information-circle-outline" size={16} color={network === 'mainnet' ? Colors.mainnet : Colors.testnet} />
              <Text style={styles.netNoteText}>Only send Stellar assets on {network === 'mainnet' ? 'Mainnet' : 'Testnet'}</Text>
            </View>
            {token ? (
              <Text style={styles.balanceLine}>This QR asks for {token.code} (issuer {shortAddr(token.issuer, 4, 4)}). You have {exactAmount(token.balance)} {token.code}.</Text>
            ) : (
              <Text style={styles.balanceLine}>You have {exactAmount(balanceAmount)} XLM.{balance.tokens?.length ? ` You can also receive ${balance.tokens.map((t) => t.code).join(', ')}.` : ''}</Text>
            )}
          </ScrollView>
          <View style={styles.footerRow}>
            <View style={styles.flex1}><Button label="Copy" icon="copy-outline" onPress={copyAddress} accessibilityLabel="Copy address" fullWidth /></View>
            <View style={styles.flex1}><Button label="Share" icon="share-outline" variant="secondary" onPress={shareAddress} accessibilityLabel="Share address" fullWidth /></View>
          </View>
        </>
      )}

      {mode === 'qr' && (
        showQr ? (
          <ScrollView contentContainerStyle={styles.addressArea}>
            <PaymentRequestQr
              address={address}
              amount={amountUnits}
              asset={requestAsset(qrUnit)}
              onPaid={(p) => {
                if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
                setShowQr(false)
                setAmount('')
                openReceipt(router, {
                  title: 'QR payment received',
                  amountCents: p.amount * 100,
                  assetCode: qrUnit,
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
            <Text style={styles.nfcPrompt}>Enter the amount, then show the QR. The payer scans it with Noir or any Stellar wallet.</Text>
            <Segmented value={qrUnit} onChange={setQrUnit} options={CHARGE_UNITS} style={styles.unit} />
            <AmountEntry
              value={amount}
              onChangeValue={setAmount}
              assetCode={qrUnit}
              error={qrReady ? null : `Add ${qrUnit} to your wallet first, so it can receive it.`}
              caption="Request a set amount"
              quickAmounts={[5, 10, 25, 50]}
              ctaLabel="Show QR"
              onSubmit={() => setShowQr(true)}
              ctaDisabled={amountUnits <= 0 || !qrReady}
            />
            {qrReady ? null : <TextAction label={`Add ${qrUnit}`} icon="add" onPress={() => router.push('/token/add')} />}
          </>
        )
      )}

      {mode === 'nfc' && (
        <>
          <Text style={styles.nfcPrompt}>Enter the amount, then have the payer tap their card on your phone.</Text>
          <Segmented
            value={unit}
            onChange={(u) => { resetNfc(); setUnit(u) }}
            options={CHARGE_UNITS}
            style={styles.unit}
          />
          <AmountEntry
            value={amount}
            onChangeValue={(v) => { setNfcError(''); setNotLinked(false); setCardFix(null); setAmount(v) }}
            assetCode={unit}
            caption="Paid from the card’s tap balance"
            error={nfcError || null}
            quickAmounts={[5, 10, 25, 50]}
            ctaLabel="Tap card to receive"
            onSubmit={handleNfcReceive}
            ctaDisabled={amountUnits <= 0 || nfcState !== 'idle'}
          />
          {notLinked && (
            <TextAction label="Link this card" icon="link-outline" onPress={() => router.push('/link-device')} />
          )}
          {cardFix && (
            <TextAction label={CARD_FIX_LABEL[cardFix.mode]} icon="add" onPress={() => router.push({ pathname: '/agent-fund/[id]', params: cardFix })} />
          )}
        </>
      )}

      <ProcessingOverlay
        visible={nfcState !== 'idle'}
        variant={nfcState === 'scanning' ? 'nfc' : 'verify'}
        title={nfcState === 'scanning' ? 'Hold the card to your phone' : 'Authorizing payment'}
        subtitle={`Receiving ${exactAmount(amountUnits)} ${unit}`}
        steps={[
          { label: nfcState === 'scanning' ? 'Waiting for card' : 'Card detected', state: nfcState === 'scanning' ? 'active' : 'done' },
          { label: 'Agent signs the payment', state: nfcState === 'processing' ? 'active' : 'pending' },
          { label: 'Submitted to Stellar', state: 'pending' },
        ]}
        onCancel={nfcState === 'scanning' ? cancelNfc : undefined}
      />

      <Toast
        visible={toast.visible}
        type={toast.type}
        title={toast.title}
        message={toast.message}
        onDismiss={() => setToast((prev) => ({ ...prev, visible: false }))}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex1: { flex: 1 },
  segment: { marginHorizontal: Layout.gutter, marginTop: Spacing.xs, marginBottom: Spacing.xs },
  unit: { marginHorizontal: Layout.gutter, marginTop: Spacing.sm },
  addressArea: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md, paddingHorizontal: Layout.gutter, paddingVertical: Spacing.lg },
  walletName: { ...Type.headline, maxWidth: '100%' },
  // QR on white, in a rounded card (like Wallet's pass barcode).
  qrCard: { padding: Spacing.md, backgroundColor: Colors.white, borderRadius: 20 },
  addressBox: { alignSelf: 'stretch', paddingHorizontal: Layout.gutter, paddingVertical: 12, borderRadius: Layout.groupRadius, backgroundColor: Colors.groupedBg },
  fullAddress: { ...Type.subhead, fontFamily: Fonts.mono, color: Colors.white, textAlign: 'center' },
  netNote: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, maxWidth: '100%' },
  netNoteText: { ...Type.footnote, flexShrink: 1 },
  balanceLine: { ...Type.footnote, alignSelf: 'stretch', textAlign: 'center', fontVariant: ['tabular-nums'] },
  footerRow: { flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
  nfcPrompt: { ...Type.subhead, textAlign: 'center', paddingHorizontal: Spacing.xl, paddingTop: Spacing.md },
})
