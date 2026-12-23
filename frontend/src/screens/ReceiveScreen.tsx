import { useState } from 'react'
import { View, Text, StyleSheet, ScrollView, Share, Platform, useWindowDimensions } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { buildPaymentRequestUri } from '@/lib/paymentQr'
import QRCode from 'react-native-qrcode-svg'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { Colors, Spacing, Fonts, Type, Layout } from '@/constants/theme'
import { Toast } from '@/components/Toast'
import { useAppStore } from '@/store/useAppStore'
import { stellarService } from '@/services/stellar-service'
import { useBackTo } from '@/hooks/useBackTo'
import { AmountEntry } from '@/components/flow/AmountEntry'
import { keypadValueToNumber } from '@/lib/keypadInput'
import { openReceipt } from '@/lib/receipt'
import { CHARGE_UNITS, requestAsset, walletAccepts, type ChargeUnit } from '@/lib/linkedCardPayment'
import { AssetChip, groupAddress } from '@/screens/SendScreen'
import { ErrorState } from '@/components/ui/ErrorState'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ListRow, ListSection, TextAction } from '@/components/ui/List'
import { Button } from '@/components/Button'
import { TapGlyph } from '@/components/brand/BrandGlyph'
import { TokenIcon } from '@/components/TokenIcon'
import { PaymentRequestQr } from '@/components/flow/PaymentRequestQr'

/**
 * Receive is one screen: your code and address first, then the other ways to
 * get paid as rows (a request with an amount, or charging a card). The card
 * charge lives on Charge (/tap); requesting an amount is a step here.
 */
type View_ = 'code' | 'amount' | 'request'

export function ReceiveScreen() {
  const router = useRouter()
  const params = useLocalSearchParams<{ asset?: string }>()
  const { user, balance } = useAppStore()
  const network = useAppStore((s) => s.network)
  const { width: windowWidth } = useWindowDimensions()
  // QR fits a 360dp phone with gutters + the white card's padding; caps at 220.
  const qrSize = Math.min(220, Math.max(160, windowWidth - Layout.gutter * 2 - Spacing.md * 2 - 64))
  // Opened from a token's page: the address QR asks for that token.
  const token = params.asset ? balance.tokens?.find((t) => `${t.code}:${t.issuer}` === params.asset) : undefined
  const [view, setView] = useState<View_>('code')
  const [amount, setAmount] = useState('')
  const [pickUnit, setPickUnit] = useState(false)
  // A request asks for one token: USDC when this wallet can hold it.
  const [unit, setUnit] = useState<ChargeUnit>(() => (walletAccepts('USDC', balance.tokens) ? 'USDC' : 'XLM'))
  const unitReady = walletAccepts(unit, balance.tokens)
  const [toast, setToast] = useState<{ visible: boolean; title: string; message?: string }>({ visible: false, title: '' })

  const address = user?.stellarPublicKey ?? ''
  const amountUnits = keypadValueToNumber(amount)
  const netName = network === 'mainnet' ? 'Mainnet' : 'Testnet'
  const accepts = ['XLM', ...(balance.tokens ?? []).map((t) => t.code)]

  const copyAddress = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    await Clipboard.setStringAsync(address)
    setToast({ visible: true, title: 'Address copied', message: 'Your Stellar address is on the clipboard.' })
  }

  const shareAddress = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    await Share.share({ message: token ? `Send ${token.code} to me on Noir: ${address}` : `My Stellar address: ${address}` })
  }

  // Back steps within Receive: request QR → amount → your code.
  useBackTo(view !== 'code', () => setView((v) => (v === 'request' ? 'amount' : 'code')))

  // The active account's label (kept in step by services/accounts.ts).
  const name = user?.displayName?.trim() || 'My wallet'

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

  if (view === 'request') {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Request" onBackPress={() => setView('amount')} />
        <ScrollView contentContainerStyle={styles.codeArea}>
          <PaymentRequestQr
            address={address}
            amount={amountUnits}
            asset={requestAsset(unit)}
            onPaid={(p) => {
              if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
              setView('code')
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
          <TextAction label="Change amount" icon="create-outline" onPress={() => setView('amount')} />
        </ScrollView>
      </SafeAreaView>
    )
  }

  if (view === 'amount') {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Request" onBackPress={() => setView('code')} />
        <View style={styles.unitRow}>
          <AssetChip code={unit} asset={unit === 'XLM' ? 'native' : requestAsset(unit)} onPress={() => setPickUnit((v) => !v)} />
        </View>
        {pickUnit ? (
          <ListSection first style={styles.unitList}>
            {CHARGE_UNITS.map((o, i) => (
              <ListRow
                key={o.value}
                iconNode={<TokenIcon asset={o.value === 'XLM' ? 'native' : requestAsset(o.value)} size={30} />}
                title={o.label}
                subtitle={walletAccepts(o.value, balance.tokens) ? undefined : `Add ${o.value} to your wallet first`}
                right={o.value === unit ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : undefined}
                last={i === CHARGE_UNITS.length - 1}
                onPress={() => { setUnit(o.value); setPickUnit(false) }}
                accessibilityLabel={`Request ${o.label}${o.value === unit ? ', selected' : ''}`}
              />
            ))}
          </ListSection>
        ) : (
          <>
            <AmountEntry
              value={amount}
              onChangeValue={setAmount}
              assetCode={unit}
              error={unitReady ? null : `Add ${unit} to your wallet first, so it can receive it.`}
              caption="Any Stellar wallet can pay it by scanning"
              quickAmounts={[5, 10, 25, 50]}
              ctaLabel="Create request"
              onSubmit={() => setView('request')}
              ctaDisabled={amountUnits <= 0 || !unitReady}
            />
            {unitReady ? null : <TextAction label={`Add ${unit}`} icon="add" onPress={() => router.push('/token/add')} />}
          </>
        )}
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Receive" onBackPress={() => router.back()} />
      <ScrollView contentContainerStyle={styles.codeArea} showsVerticalScrollIndicator={false}>
        <View style={styles.who}>
          <Text style={styles.walletName} numberOfLines={1}>{name}</Text>
          <View style={styles.netRow}>
            <View style={[styles.netDot, { backgroundColor: network === 'mainnet' ? Colors.mainnet : Colors.testnet }]} />
            <Text style={styles.netText}>Stellar {netName}</Text>
          </View>
        </View>
        <View style={styles.qrCard}>
          <QRCode value={token ? buildPaymentRequestUri({ destination: address, asset: { code: token.code, issuer: token.issuer }, networkPassphrase: stellarService.passphrase }) : address} size={qrSize} backgroundColor={Colors.white} color={Colors.black} />
        </View>
        <PressableScale onPress={copyAddress} accessibilityRole="button" accessibilityLabel={`Your address ${address}. Copy`}>
          <Text style={styles.fullAddress}>{groupAddress(address)}</Text>
        </PressableScale>
        <View style={styles.actions}>
          <View style={styles.flex1}><Button label="Copy" icon="copy-outline" variant="secondary" onPress={copyAddress} accessibilityLabel="Copy address" fullWidth /></View>
          <View style={styles.flex1}><Button label="Share" icon="share-outline" variant="secondary" onPress={shareAddress} accessibilityLabel="Share address" fullWidth /></View>
        </View>
        <ListSection
          style={styles.more}
          footer={token
            ? `This code asks for ${token.code}. Only send it on Stellar ${netName}.`
            : `Accepts ${accepts.join(', ')} on Stellar ${netName} only.`}
        >
          <ListRow
            icon="arrow-down"
            iconColor={Colors.gold}
            title="Request an amount"
            subtitle="A code with the amount filled in"
            chevron
            onPress={() => setView('amount')}
          />
          <ListRow
            iconNode={<TapGlyph size={18} color={Colors.gold} />}
            iconColor={Colors.gold}
            title="Take a card payment"
            subtitle="Charge a Noir card by tap"
            chevron
            last
            onPress={() => router.push('/tap')}
          />
        </ListSection>
      </ScrollView>

      <Toast
        visible={toast.visible}
        type="success"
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
  codeArea: { flexGrow: 1, alignItems: 'center', gap: Spacing.md, paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.lg },
  who: { alignItems: 'center', gap: 2, maxWidth: '100%' },
  walletName: { ...Type.title3, maxWidth: '100%' },
  netRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  netDot: { width: 7, height: 7, borderRadius: 4 },
  netText: { ...Type.footnote },
  // QR on white, in a rounded card (like Wallet's pass barcode).
  qrCard: { padding: Spacing.md, backgroundColor: Colors.white, borderRadius: 20 },
  fullAddress: { ...Type.subhead, fontFamily: Fonts.mono, color: Colors.labelSecondary, textAlign: 'center', paddingHorizontal: Spacing.lg },
  actions: { flexDirection: 'row', gap: 12, alignSelf: 'stretch' },
  more: { alignSelf: 'stretch' },
  unitRow: { alignItems: 'center', paddingTop: Spacing.md },
  unitList: { marginHorizontal: Layout.gutter },
})
