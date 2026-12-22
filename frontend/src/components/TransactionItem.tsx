import { memo } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { PressableScale } from '@/components/brand/PressableScale'
import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import { Transaction } from '@/types'
import { isIncomingTx, isSwapTx, formatAmount, formatSignedAmount, formatSwapPair, formatSwapSpent, txTitle } from '@/lib/txFormat'
import { txCounterparty } from '@/components/ui/format'
import { Colors, Spacing, Type, Layout, FontScaleCap } from '@/constants/theme'

interface TransactionItemProps {
  transaction: Transaction
  onPress?: () => void
  testID?: string
}

export const TransactionItem = memo(function TransactionItem({ transaction, onPress, testID }: TransactionItemProps) {
  const router = useRouter()
  
  const statusConfig = {
    pending: { color: Colors.warning, icon: 'time-outline' as const, label: 'Pending' },
    confirmed: { color: Colors.success, icon: 'checkmark-circle-outline' as const, label: 'Confirmed' },
    failed: { color: Colors.danger, icon: 'close-circle-outline' as const, label: 'Failed' },
  }

  const FALLBACK_CONFIG = { color: Colors.mutedWhite, icon: 'help-circle-outline' as const, label: 'Unknown' }

  const config = statusConfig[transaction.status] ?? FALLBACK_CONFIG
  const swap = isSwapTx(transaction)
  const amountStr = swap ? formatSwapPair(transaction) : `${formatAmount(transaction.amountCents)} ${transaction.assetCode}`
  const isIncoming = !swap && isIncomingTx(transaction)

  const handlePress = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    if (onPress) {
      onPress()
    } else {
      router.push(`/transaction/${transaction.id}`)
    }
  }

  const failed = transaction.status === 'failed'
  const time = new Date(transaction.createdAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const title = txTitle(transaction)
  const direction = swap ? 'Swapped' : isIncoming ? 'Received' : 'Sent'
  const amountColor = failed ? Colors.labelSecondary : isIncoming ? Colors.success : Colors.white

  return (
    <PressableScale
      style={styles.container}
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${direction} ${amountStr}, ${time}, ${config.label}`}
      accessibilityHint="Opens the transaction"
      testID={testID}
    >
      <View style={[styles.iconWrap, { backgroundColor: failed ? Colors.fillTertiary : isIncoming ? `${Colors.success}26` : Colors.groupedBg }]}>
        <Ionicons name={failed ? 'close' : swap ? 'swap-horizontal' : isIncoming ? 'arrow-down' : 'arrow-up'} size={18} color={failed ? Colors.danger : isIncoming ? Colors.success : Colors.white} />
      </View>
      <View style={styles.info}>
        <Text style={styles.merchant} numberOfLines={1}>{title}</Text>
        <Text style={styles.meta} numberOfLines={1}>{txCounterparty(transaction) || direction} · {time}</Text>
      </View>
      <View style={styles.amountSection}>
        <Text style={[styles.amount, { color: amountColor }, failed && styles.struck]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} maxFontSizeMultiplier={FontScaleCap.row}>{formatSignedAmount(transaction)}</Text>
        {swap ? <Text style={styles.status} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.row}>{formatSwapSpent(transaction)}</Text> : null}
        {transaction.status !== 'confirmed' && <Text style={[styles.status, { color: config.color }]}>{config.label}</Text>}
      </View>
      <View style={styles.separator} />
    </PressableScale>
  )
})

const styles = StyleSheet.create({
  // Plain list row (iOS): circular glyph tile, title/subtitle, trailing amount,
  // hairline separator inset to the text.
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: Layout.rowHeightTall,
    paddingVertical: Spacing.sm,
  },
  iconWrap: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  info: { flex: 1, minWidth: 0 },
  merchant: { ...Type.body },
  meta: { ...Type.footnote, marginTop: 1 },
  amountSection: { alignItems: 'flex-end', flexShrink: 1, maxWidth: '50%' },
  amount: { ...Type.amount },
  struck: { textDecorationLine: 'line-through' },
  status: { ...Type.caption1, fontWeight: '500', marginTop: 2 },
  separator: { position: 'absolute', left: 48, right: 0, bottom: 0, height: Layout.hairline, backgroundColor: Colors.separator },
})
