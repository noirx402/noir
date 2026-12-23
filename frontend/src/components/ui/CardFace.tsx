import { View, Text, StyleSheet, StyleProp, ViewStyle, useWindowDimensions } from 'react-native'
import { LinearGradient } from 'expo-linear-gradient'
import { TapGlyph } from '@/components/brand/BrandGlyph'
import { Colors, FontScaleCap, Gradient, Layout, Spacing, Type } from '@/constants/theme'

/**
 * A Wallet-style card face (ISO card ratio 1.586, 16 dp corners, a quiet
 * gradient). Its width follows the screen, so it fits a 360 dp phone.
 */
export function CardFace({ label, amount, unit, status, statusColor, caption, maxWidth = 420, style }: {
  label: string
  amount?: string
  unit?: string
  status?: string
  statusColor?: string
  caption?: string
  maxWidth?: number
  style?: StyleProp<ViewStyle>
}) {
  const { width } = useWindowDimensions()
  const w = Math.min(width - Layout.gutter * 2, maxWidth)
  const big = w >= 300
  return (
    <View
      style={[styles.cardShadow, { width: w }, style]}
      accessible
      accessibilityLabel={[label, caption, amount != null ? `${amount} ${unit ?? ''}`.trim() : null, status].filter(Boolean).join(', ')}
    >
      <LinearGradient
        colors={[Gradient.cardTop, Gradient.cardMid, Gradient.cardBottom]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.card, { padding: big ? 20 : 16 }]}
      >
        <View style={styles.cardTop}>
          <Text style={[styles.cardLabel, !big && styles.cardLabelSmall]} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.row}>{label}</Text>
          <TapGlyph size={big ? 26 : 22} color={Colors.gold} />
        </View>
        <View>
          {!!caption && <Text style={styles.cardCaption} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.row}>{caption}</Text>}
          {amount != null && (
            <View style={styles.cardAmountRow}>
              <Text style={[styles.cardAmount, !big && styles.cardAmountSmall]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={FontScaleCap.display}>{amount}</Text>
              {!!unit && <Text style={styles.cardUnit} maxFontSizeMultiplier={FontScaleCap.display}>{unit}</Text>}
            </View>
          )}
          {!!status && (
            <View style={styles.cardStatus}>
              <View style={[styles.cardDot, { backgroundColor: statusColor ?? Colors.labelSecondary }]} />
              <Text style={[styles.cardStatusText, statusColor ? { color: statusColor } : null]} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.row}>{status}</Text>
            </View>
          )}
        </View>
      </LinearGradient>
    </View>
  )
}

const styles = StyleSheet.create({
  cardShadow: { alignSelf: 'center', borderRadius: 16 },
  card: { aspectRatio: 1.586, borderRadius: 16, justifyContent: 'space-between', borderWidth: StyleSheet.hairlineWidth, borderColor: Gradient.cardEdge, overflow: 'hidden' },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  cardLabel: { ...Type.headline, flex: 1 },
  cardLabelSmall: { fontSize: Type.subhead.fontSize, lineHeight: Type.subhead.lineHeight },
  cardCaption: { ...Type.footnote, marginBottom: 2 },
  cardAmountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  cardAmount: { ...Type.display, fontSize: 36, lineHeight: 44, flexShrink: 1 },
  cardAmountSmall: { fontSize: 28, lineHeight: 36 },
  cardUnit: { ...Type.subhead, fontWeight: '600' },
  cardStatus: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: Spacing.xs },
  cardDot: { width: 6, height: 6, borderRadius: 3 },
  cardStatusText: { ...Type.footnote, flexShrink: 1 },
})
