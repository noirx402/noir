import { View, Text, StyleSheet } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { NumericKeypad } from '@/components/NumericKeypad'
import { Colors, Spacing, Type, Layout, FontScaleCap, Fonts } from '@/constants/theme'
import { formatAmount } from '@/lib/txFormat'
import { Button } from '@/components/Button'

interface AmountEntryProps {
  value: string
  onChangeValue: (v: string) => void
  assetCode?: string
  /** Small line under the amount, e.g. "Available 120.00 XLM". */
  caption?: string
  /** Replaces the caption in red when the amount can't be used. */
  error?: string | null
  quickAmounts?: number[]
  ctaLabel: string
  onSubmit: () => void
  ctaDisabled?: boolean
}

/** Big-number amount entry with quick picks and the on-screen keypad. */
export function AmountEntry({
  value,
  onChangeValue,
  assetCode = 'XLM',
  caption,
  error,
  quickAmounts = [],
  ctaLabel,
  onSubmit,
  ctaDisabled,
}: AmountEntryProps) {
  const display = value === '' ? '0' : value
  return (
    <View style={styles.container}>
      <View style={styles.amountBlock}>
        <View style={styles.amountRow}>
          <Text style={[styles.amount, value === '' && styles.amountEmpty]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={FontScaleCap.display}>
            {display}
          </Text>
          <Text style={styles.asset} maxFontSizeMultiplier={FontScaleCap.display}>{assetCode}</Text>
        </View>
        {error ? (
          <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>
        ) : caption ? (
          <Text style={styles.caption}>{caption}</Text>
        ) : null}
      </View>

      {quickAmounts.length > 0 && (
        <View style={styles.chips}>
          {quickAmounts.map((a) => {
            const active = value === String(a)
            return (
              <PressableScale
                key={a}
                style={[styles.chip, active && styles.chipActive]}
                onPress={() => onChangeValue(String(a))}
                accessibilityRole="button"
                accessibilityLabel={`${a} ${assetCode}`}
              >
                <Text style={[styles.chipLabel, active && styles.chipLabelActive]} maxFontSizeMultiplier={FontScaleCap.row}>{formatAmount(a * 100).replace(/\.00$/, '')}</Text>
              </PressableScale>
            )
          })}
        </View>
      )}

      <NumericKeypad value={value} onChangeValue={onChangeValue} allowDecimal maxDigits={7} />

      <View style={styles.footer}>
        <Button label={ctaLabel} onPress={onSubmit} disabled={ctaDisabled} fullWidth />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'flex-end', paddingBottom: Spacing.sm },
  amountBlock: { flex: 1, minHeight: 96, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Layout.gutter },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, maxWidth: '100%' },
  // Large and light, like the Apple Cash amount entry.
  amount: { ...Type.display, fontSize: 56, lineHeight: 64, flexShrink: 1 },
  amountEmpty: { color: Colors.labelTertiary },
  asset: { ...Type.title3, fontFamily: Fonts.displayRg, color: Colors.labelSecondary },
  caption: { ...Type.subhead, marginTop: 4, textAlign: 'center' },
  error: { ...Type.subhead, marginTop: 4, color: Colors.danger, textAlign: 'center' },
  chips: { flexDirection: 'row', justifyContent: 'center', gap: Spacing.sm, marginBottom: Spacing.sm, paddingHorizontal: Layout.gutter },
  chip: { flex: 1, maxWidth: 76, minHeight: 36, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 999, backgroundColor: Colors.fillTertiary, alignItems: 'center' },
  chipActive: { backgroundColor: Colors.goldTint },
  chipLabel: { ...Type.subhead, color: Colors.white, fontWeight: '500', fontVariant: ['tabular-nums'] },
  chipLabelActive: { color: Colors.goldText, fontWeight: '600' },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.xs },
})
