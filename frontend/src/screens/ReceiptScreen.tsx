import { useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, Linking, Animated, Easing, Image, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useLocalSearchParams, useRouter } from 'expo-router'
import * as Haptics from 'expo-haptics'
import * as MediaLibrary from 'expo-media-library'
import * as Sharing from 'expo-sharing'
import { captureRef } from 'react-native-view-shot'
import { useReducedMotion } from 'react-native-reanimated'
import { Toast } from '@/components/Toast'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, Fonts, FontScaleCap, Layout, Type } from '@/constants/theme'
import { GroupedRow, GroupedSection, TextAction } from '@/components/ui/List'
import { fromReceiptParams } from '@/lib/receipt'
import { logger } from '@/lib/logger'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { FullAddress, amountLineHeight, exactAmount, fitAmountSize } from '@/screens/SendScreen'

const NOIR_MARK = require('../../assets/noir-mark.png')

/**
 * GCash-style receipt shown when a transaction finishes, and from Transaction
 * Detail. The card is captured as a PNG for Save (gallery) and Share.
 */
export function ReceiptScreen() {
  const router = useRouter()
  const params = useLocalSearchParams()
  const network = useAppStore((s) => s.network)
  const receipt = fromReceiptParams(params)
  const shotRef = useRef<View>(null)
  const { width, fontScale } = useWindowDimensions()
  const [busy, setBusy] = useState<'save' | 'share' | null>(null)
  const [toast, setToast] = useState<{ visible: boolean; type: 'success' | 'error'; title: string; message?: string }>({
    visible: false, type: 'success', title: '',
  })

  const reduced = useReducedMotion()
  const pop = useRef(new Animated.Value(reduced ? 1 : 0)).current
  useEffect(() => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
    if (reduced) return
    Animated.timing(pop, { toValue: 1, duration: 420, easing: Easing.out(Easing.back(1.6)), useNativeDriver: true }).start()
  }, [pop, reduced])

  const done = () => {
    if (router.canDismiss()) router.dismissAll()
    router.replace('/(tabs)')
  }

  if (!receipt) {
    return (
      <SafeAreaView style={styles.container}>
        <ErrorState
          icon="receipt-outline"
          tone="neutral"
          title="Receipt not available"
          message="Open the payment from Activity to see its details."
          primary={{ label: 'Done', onPress: done }}
        />
      </SafeAreaView>
    )
  }

  const incoming = receipt.direction === 'in'
  const failed = receipt.status === 'failed'
  const pending = receipt.status === 'pending'
  const accent = failed ? Colors.danger : pending ? Colors.warning : Colors.success
  const sign = failed ? '' : incoming ? '+' : '−'
  const date = new Date(receipt.createdAt)
  const dateLabel = `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}, ${date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`
  const explorerUrl = receipt.hash
    ? `https://stellar.expert/explorer/${network === 'testnet' ? 'testnet' : 'public'}/tx/${receipt.hash}`
    : null
  const amountLabel = `${sign}${exactAmount(receipt.amountCents / 100, 2)}`
  const amountSize = fitAmountSize(amountLabel, 48, width - 2 * Layout.gutter - receipt.assetCode.length * 15 - 6, fontScale)
  const isAddress = !!receipt.counterparty && /^[GC][A-Z2-7]{55}$/.test(receipt.counterparty)
  const counterpartyLabel = receipt.counterpartyLabel ?? (incoming ? 'From' : 'To')
  const headline = failed ? 'Transaction failed' : pending ? 'Submitted' : incoming ? 'Received' : /^(Swapped|Paid) /.test(receipt.title) ? receipt.title : 'Sent successfully'

  const capture = async (): Promise<string> => {
    if (!shotRef.current) throw new Error('Could not create the receipt image')
    return captureRef(shotRef, { format: 'png', quality: 1, result: 'tmpfile' })
  }

  const save = async () => {
    setBusy('save')
    try {
      const uri = await capture()
      // Write-only access: saving a receipt never needs to read the gallery.
      const perm = await MediaLibrary.requestPermissionsAsync(true, ['photo'])
      if (!perm.granted) {
        // Fall back to the share sheet, which offers "Save to device" anyway.
        await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: 'Save receipt' })
        return
      }
      // SDK 57's expo-media-library: saveToLibraryAsync is a stub that throws.
      await MediaLibrary.Asset.create(uri)
      setToast({ visible: true, type: 'success', title: 'Saved', message: 'Receipt saved to your photos' })
    } catch (e: any) {
      logger.warn('receipt save failed:', e?.message)
      setToast({ visible: true, type: 'error', title: 'Could not save', message: e?.message ?? 'Try Share instead' })
    } finally {
      setBusy(null)
    }
  }

  const share = async () => {
    setBusy('share')
    try {
      const uri = await capture()
      await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: 'Share receipt' })
    } catch (e: any) {
      logger.warn('receipt share failed:', e?.message)
      setToast({ visible: true, type: 'error', title: 'Could not share', message: e?.message })
    } finally {
      setBusy(null)
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* collapsable={false} keeps this a real native view so it can be captured. */}
        <View ref={shotRef} collapsable={false} style={styles.shot}>
          <Animated.View style={[styles.hero, { transform: [{ scale: pop }] }]}>
            <Ionicons name={failed ? 'close-circle' : pending ? 'time' : 'checkmark-circle'} size={56} color={accent} />
          </Animated.View>
          <Text style={styles.headline} accessibilityRole="header">{headline}</Text>
          <Text style={[styles.amount, { fontSize: amountSize, lineHeight: amountLineHeight(amountSize) }, failed && styles.amountFailed]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={FontScaleCap.display}>
            {amountLabel} <Text style={styles.asset}>{receipt.assetCode}</Text>
          </Text>
          {!!receipt.note && <Text style={styles.note}>{receipt.note}</Text>}

          <GroupedSection style={styles.rows}>
            {!receipt.counterparty ? null : isAddress
              ? <FullAddress label={counterpartyLabel} address={receipt.counterparty} />
              : <GroupedRow label={counterpartyLabel} value={receipt.counterparty} />}
            <GroupedRow label="Date" value={dateLabel} />
            <GroupedRow label="Status" value={failed ? 'Failed' : pending ? 'Pending' : 'Confirmed'} valueStyle={{ color: accent }} />
            <GroupedRow label="Network" value={network === 'testnet' ? 'Stellar Testnet' : 'Stellar'} />
            {receipt.hash ? <GroupedRow label="Reference" value={`${receipt.hash.slice(0, 8)}…${receipt.hash.slice(-6)}`} mono /> : null}
          </GroupedSection>

          <View style={styles.brandRow}>
            <Image source={NOIR_MARK} style={styles.mark} resizeMode="contain" />
            <Text style={styles.brand}>Noir</Text>
          </View>
        </View>

        <View style={styles.actions}>
          <TextAction label={busy === 'save' ? 'Saving…' : 'Save'} icon="download-outline" onPress={save} disabled={!!busy} center={false} />
          <TextAction label={busy === 'share' ? 'Opening…' : 'Share'} icon="share-social-outline" onPress={share} disabled={!!busy} center={false} />
          {explorerUrl && <TextAction label="Explorer" icon="open-outline" onPress={() => Linking.openURL(explorerUrl)} center={false} />}
        </View>
      </ScrollView>

      <View style={styles.bottom}>
        <Button label="Done" onPress={done} fullWidth />
      </View>

      <Toast
        visible={toast.visible}
        type={toast.type}
        title={toast.title}
        message={toast.message}
        onDismiss={() => setToast((p) => ({ ...p, visible: false }))}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  scroll: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingTop: Spacing.xl },
  shot: { backgroundColor: Colors.surfaceBg, alignItems: 'center', paddingBottom: Spacing.md },
  hero: { marginBottom: Spacing.sm },
  headline: { ...Type.title2, alignSelf: 'stretch', color: Colors.white, textAlign: 'center' },
  amount: { ...Type.display, maxWidth: '100%', marginTop: Spacing.xs, textAlign: 'center' },
  amountFailed: { color: Colors.labelSecondary, textDecorationLine: 'line-through' },
  asset: { ...Type.title3, fontFamily: Fonts.displayRg, color: Colors.labelSecondary },
  note: { ...Type.subhead, alignSelf: 'stretch', color: Colors.labelSecondary, textAlign: 'center', marginTop: Spacing.sm },
  rows: { alignSelf: 'stretch' },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.lg },
  mark: { width: 16, height: 17 },
  brand: { ...Type.footnote, color: Colors.labelSecondary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: Spacing.lg, paddingVertical: Spacing.md },
  bottom: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
