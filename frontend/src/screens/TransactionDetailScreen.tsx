import { View, Text, StyleSheet, ScrollView, Share, Linking, useWindowDimensions } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useLocalSearchParams } from 'expo-router'
import * as Clipboard from 'expo-clipboard'
import { Colors, Spacing, FontSize, FontWeight, BorderRadius, Fonts, FontScaleCap, Layout, Type } from '@/constants/theme'
import { GroupedRow, GroupedSection } from '@/components/ui/List'
import { StatusPill } from '@/components/StatusPill'
import { Toast } from '@/components/Toast'
import { useAppStore } from '@/store/useAppStore'
import { useState } from 'react'
import { colorWithOpacity } from '@/constants/designTokens'
import { isIncomingTx, formatAmount, formatSignedAmount, txTitle, shortAddress } from '@/lib/txFormat'
import { openReceipt, receiptFromTransaction } from '@/lib/receipt'
import { ScreenHeader } from '@/components/ScreenHeader'
import { TextAction } from '@/components/ui/List'
import { ErrorState } from '@/components/ui/ErrorState'
import { fitAmountSize } from '@/screens/SendScreen'

export function TransactionDetailScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const { transactions, network } = useAppStore()
  const { width, fontScale } = useWindowDimensions()
  const [toast, setToast] = useState<{ visible: boolean; type: 'success' | 'info'; title: string; message?: string }>({
    visible: false,
    type: 'success',
    title: '',
  })

  const tx = transactions.find((t) => t.id === id) ?? null
  // Sign, title and counterparty all come from the shared rules so this
  // screen matches the list it was opened from.
  const isIncoming = tx ? isIncomingTx(tx) : false
  const failed = tx?.status === 'failed'
  const title = tx ? txTitle(tx) : ''
  const signedAmount = tx ? formatSignedAmount(tx) : ''
  const plainAmount = tx ? `${formatAmount(tx.amountCents)} ${tx.assetCode}` : ''
  const counterpartyLabel = isIncoming ? 'From' : 'To'
  // On-chain records keep the full counterparty address in merchantId.
  const counterparty = tx?.merchantId && tx.merchantId !== tx.userId ? tx.merchantId : ''
  const accent = failed ? Colors.danger : isIncoming ? Colors.success : Colors.white
  const date = tx ? new Date(tx.createdAt) : new Date()
  const formattedDate = date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
  const formattedTime = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })

  const copyValue = async (value: string, what: string) => {
    await Clipboard.setStringAsync(value)
    setToast({ visible: true, type: 'success', title: `${what} copied`, message: `${what} copied to clipboard` })
  }
  const copyHash = () => tx?.stellarTxHash && copyValue(tx.stellarTxHash, 'Hash')

  const explorerUrl = tx?.stellarTxHash
    ? network === 'testnet'
      ? `https://stellar.expert/explorer/testnet/tx/${tx.stellarTxHash}`
      : `https://stellar.expert/explorer/public/tx/${tx.stellarTxHash}`
    : null

  const openExplorer = () => {
    if (explorerUrl) Linking.openURL(explorerUrl)
  }

  const shareTx = async () => {
    if (!tx) return
    const lines = [
      `Noir — ${title}`,
      `Amount: ${signedAmount}`,
      counterparty ? `${counterpartyLabel}: ${counterparty}` : null,
      `Date: ${formattedDate}, ${formattedTime}`,
      `Status: ${tx.status}`,
      `Hash: ${tx.stellarTxHash || 'N/A'}`,
    ]
    await Share.share({ message: lines.filter(Boolean).join('\n') })
  }

  if (!tx) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Transaction" onBackPress={() => router.back()} />
        <ErrorState icon="search-outline" tone="neutral" title="Transaction not found" message="It may still be syncing from Stellar. Pull to refresh your activity, then try again." primary={{ label: 'Back', onPress: () => router.back() }} />
      </SafeAreaView>
    )
  }

  const statusColor = failed ? Colors.danger : tx.status === 'pending' ? Colors.warning : Colors.success
  const statusText = tx.status.charAt(0).toUpperCase() + tx.status.slice(1)

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader
        title="Transaction"
        onBackPress={() => router.back()}
        rightAction={
          <PressableScale onPress={shareTx} hitSlop={10} accessibilityRole="button" accessibilityLabel="Share">
            <Ionicons name="share-outline" size={22} color={Colors.white} />
          </PressableScale>
        }
      />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.hero}>
          <Text style={styles.name} numberOfLines={2}>{title}</Text>
          <Text style={[styles.amount, { color: accent, fontSize: fitAmountSize(signedAmount, 48, width - 2 * Layout.gutter, fontScale) }, failed && styles.amountFailed]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={FontScaleCap.display}>{signedAmount}</Text>
          <Text style={[styles.status, { color: statusColor }]}>{statusText}</Text>
          {failed && tx.errorMessage ? <Text style={styles.errorMsg}>{tx.errorMessage}</Text> : null}
        </View>

        <GroupedSection style={styles.firstGroup}>
          <GroupedRow label="Type" value={isIncoming ? 'Received' : 'Sent'} />
          <GroupedRow label="Amount" value={plainAmount} />
          {counterparty ? (
            <GroupedRow
              label={counterpartyLabel}
              right={
                <PressableScale style={styles.copyVal} onPress={() => copyValue(counterparty, 'Address')} accessibilityRole="button" accessibilityLabel={`Copy ${counterpartyLabel.toLowerCase()} address`}>
                  <Text style={styles.mono} numberOfLines={1} ellipsizeMode="middle">{shortAddress(counterparty)}</Text>
                  <Ionicons name="copy-outline" size={15} color={Colors.labelSecondary} />
                </PressableScale>
              }
            />
          ) : null}
          <GroupedRow label="Date" value={`${formattedDate}, ${formattedTime}`} />
          {!isIncoming && !failed ? <GroupedRow label="Network fee" value="~0.00001 XLM" /> : null}
          {tx.deviceId ? <GroupedRow label="Card" value={tx.deviceId} mono /> : null}
        </GroupedSection>
        <GroupedSection>
          {tx.stellarTxHash ? (
            <GroupedRow
              label="Transaction"
              right={
                <PressableScale style={styles.copyVal} onPress={copyHash} accessibilityRole="button" accessibilityLabel="Copy transaction hash">
                  <Text style={styles.mono} numberOfLines={1}>{tx.stellarTxHash.slice(0, 8)}…{tx.stellarTxHash.slice(-8)}</Text>
                  <Ionicons name="copy-outline" size={15} color={Colors.labelSecondary} />
                </PressableScale>
              }
            />
          ) : (
            <GroupedRow label="Operation" value={tx.id} mono />
          )}
        </GroupedSection>

        <View style={styles.actions}>
          <TextAction label="Receipt" icon="receipt-outline" onPress={() => openReceipt(router, receiptFromTransaction(tx), 'push')} center={false} />
          {tx.stellarTxHash && explorerUrl && <TextAction label="Explorer" icon="open-outline" onPress={openExplorer} center={false} />}
        </View>
      </ScrollView>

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
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.xxl },
  hero: { alignItems: 'center', gap: 4, paddingTop: Spacing.md, paddingBottom: Spacing.sm },
  name: { ...Type.subhead, color: Colors.labelSecondary, textAlign: 'center' },
  amount: { maxWidth: '100%', fontWeight: '300', letterSpacing: -0.5, fontVariant: ['tabular-nums'], textAlign: 'center' },
  amountFailed: { textDecorationLine: 'line-through' },
  status: { ...Type.subhead, fontWeight: '600' },
  errorMsg: { ...Type.footnote, color: Colors.danger, textAlign: 'center', marginTop: Spacing.xs },
  firstGroup: { marginTop: Spacing.md },
  copyVal: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6, minHeight: 22 },
  mono: { flexShrink: 1, fontFamily: Fonts.mono, fontSize: 15, lineHeight: 22, color: Colors.white },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: Spacing.lg, paddingTop: Spacing.lg },
})
