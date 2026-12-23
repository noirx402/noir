import { View, Text, StyleSheet, ScrollView, Share, Linking, useWindowDimensions } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { Colors, Spacing, FontScaleCap, Layout, Type } from '@/constants/theme'
import { GroupedRow, GroupedSection } from '@/components/ui/List'
import { useAppStore } from '@/store/useAppStore'
import { isIncomingTx, isSwapTx, formatAmount, formatSignedAmount, formatSwapPair, txTitle, shortAddress } from '@/lib/txFormat'
import { openReceipt, receiptFromTransaction } from '@/lib/receipt'
import { ScreenHeader } from '@/components/ScreenHeader'
import { TextAction } from '@/components/ui/List'
import { ErrorState } from '@/components/ui/ErrorState'
import { fitAmountSize } from '@/screens/SendScreen'

export function TransactionDetailScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const { transactions, network, devices } = useAppStore()
  const { width, fontScale } = useWindowDimensions()

  const tx = transactions.find((t) => t.id === id) ?? null
  // Sign, title and counterparty all come from the shared rules so this
  // screen matches the list it was opened from.
  const swap = tx ? isSwapTx(tx) : false
  const isIncoming = tx && !swap ? isIncomingTx(tx) : false
  const failed = tx?.status === 'failed'
  const title = tx ? txTitle(tx) : ''
  const signedAmount = tx ? formatSignedAmount(tx) : ''
  const plainAmount = tx ? `${formatAmount(tx.amountCents)} ${tx.assetCode}` : ''
  const counterpartyLabel = isIncoming ? 'From' : 'To'
  // On-chain records keep the full counterparty address in merchantId.
  const counterparty = !swap && tx?.merchantId && tx.merchantId !== tx.userId ? tx.merchantId : ''
  const accent = failed ? Colors.danger : isIncoming ? Colors.success : Colors.white
  const date = tx ? new Date(tx.createdAt) : new Date()
  const formattedDate = date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
  const formattedTime = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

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
      swap ? `Swapped: ${formatSwapPair(tx)}` : `Amount: ${signedAmount}`,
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
  const card = devices.find((d) => d.id === tx.deviceId)
  // Jost digits run a little wider than the system font fitAmountSize assumes.
  const amountSize = fitAmountSize(signedAmount, Type.display.fontSize, (width - 2 * Layout.gutter) * 0.92, fontScale)
  const statusText = tx.status.charAt(0).toUpperCase() + tx.status.slice(1)

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader
        title="Transaction"
        onBackPress={() => router.back()}
        rightAction={
          <PressableScale onPress={shareTx} style={styles.headerAction} accessibilityRole="button" accessibilityLabel="Share">
            <Ionicons name="share-outline" size={22} color={Colors.goldText} />
          </PressableScale>
        }
      />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.hero}>
          <Text style={styles.name} numberOfLines={2}>{title}</Text>
          <Text style={[styles.amount, { color: accent, fontSize: amountSize, lineHeight: Math.round(amountSize * 1.2) }, failed && styles.amountFailed]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={FontScaleCap.display}>{signedAmount}</Text>
          {swap ? <Text style={styles.name}>{formatSwapPair(tx)}</Text> : null}
          <Text style={[styles.status, { color: statusColor }]}>{statusText}</Text>
          {failed && tx.errorMessage ? <Text style={styles.errorMsg}>{tx.errorMessage}</Text> : null}
        </View>

        <GroupedSection style={styles.firstGroup}>
          {swap && tx.swapFrom ? (
            <>
              <GroupedRow label="Type" value={failed ? 'Swap, not done' : 'Swap'} />
              <GroupedRow label="Paid" value={`${formatAmount(tx.swapFrom.amountCents)} ${tx.swapFrom.assetCode}`} />
              <GroupedRow label="Received" value={plainAmount} />
            </>
          ) : (
            <>
              <GroupedRow label="Type" value={isIncoming ? 'Received' : failed ? 'Payment, not sent' : 'Sent'} />
              <GroupedRow label="Amount" value={plainAmount} />
            </>
          )}
          {counterparty ? (
            <GroupedRow label={counterpartyLabel} value={shortAddress(counterparty)} copy={counterparty} mono />
          ) : null}
          <GroupedRow label="Date" value={`${formattedDate}, ${formattedTime}`} />
          {!isIncoming && !failed && !tx.deviceId ? <GroupedRow label="Network fee" value="~0.00001 XLM" /> : null}
          {tx.deviceId ? <GroupedRow label="Card" value={card?.label ?? tx.deviceId} mono={!card} /> : null}
        </GroupedSection>
        <GroupedSection>
          {tx.stellarTxHash ? (
            <GroupedRow label="Transaction" value={`${tx.stellarTxHash.slice(0, 6)}…${tx.stellarTxHash.slice(-6)}`} copy={tx.stellarTxHash} mono />
          ) : (
            <GroupedRow label="Operation" value={tx.id} mono />
          )}
        </GroupedSection>

        <View style={styles.actions}>
          <TextAction label="Receipt" icon="receipt-outline" onPress={() => openReceipt(router, receiptFromTransaction(tx), 'push')} center={false} />
          {tx.stellarTxHash && explorerUrl && <TextAction label="Explorer" icon="open-outline" onPress={openExplorer} center={false} />}
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.xxl },
  hero: { alignItems: 'center', gap: Spacing.xs, paddingVertical: Spacing.lg },
  name: { ...Type.subhead, color: Colors.labelSecondary, textAlign: 'center' },
  amount: { ...Type.display, maxWidth: '100%', textAlign: 'center' },
  amountFailed: { textDecorationLine: 'line-through' },
  status: { ...Type.subhead, fontWeight: '600' },
  errorMsg: { ...Type.footnote, color: Colors.danger, textAlign: 'center', marginTop: Spacing.xs },
  firstGroup: { marginTop: 0 },
  headerAction: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: Spacing.lg, paddingTop: Spacing.lg },
})
