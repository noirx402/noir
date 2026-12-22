import { View, Text, StyleSheet, StyleProp, ViewStyle, useWindowDimensions } from 'react-native'
import { LinearGradient } from 'expo-linear-gradient'
import { TapGlyph } from '@/components/brand/BrandGlyph'
import { Colors, FontScaleCap, Gradient, Layout } from '@/constants/theme'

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
    <View style={[styles.cardShadow, { width: w }, style]}>
      <LinearGradient
        colors={[Gradient.cardTop, Gradient.cardMid, Gradient.cardBottom]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.card, { padding: big ? 20 : 16 }]}
      >
        <View style={styles.cardTop}>
          <Text style={[styles.cardLabel, { fontSize: big ? 17 : 15 }]} numberOfLines={1}>{label}</Text>
          <TapGlyph size={big ? 26 : 22} color={Colors.gold} />
        </View>
        <View>
          {!!caption && <Text style={styles.cardCaption} numberOfLines={1}>{caption}</Text>}
          {amount != null && (
            <View style={styles.cardAmountRow}>
              <Text style={[styles.cardAmount, { fontSize: big ? 34 : 28 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={FontScaleCap.display}>{amount}</Text>
              {!!unit && <Text style={styles.cardUnit} maxFontSizeMultiplier={FontScaleCap.display}>{unit}</Text>}
            </View>
          )}
          {!!status && (
            <View style={styles.cardStatus}>
              <View style={[styles.cardDot, { backgroundColor: statusColor ?? Colors.labelSecondary }]} />
              <Text style={[styles.cardStatusText, statusColor ? { color: statusColor } : null]} numberOfLines={1}>{status}</Text>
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
  cardLabel: { flex: 1, fontWeight: '600', color: Colors.white },
  cardCaption: { fontSize: 13, color: Colors.labelSecondary, marginBottom: 2 },
  cardAmountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  cardAmount: { flexShrink: 1, fontWeight: '600', color: Colors.white, fontVariant: ['tabular-nums'] },
  cardUnit: { fontSize: 15, fontWeight: '600', color: Colors.labelSecondary },
  cardStatus: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  cardDot: { width: 6, height: 6, borderRadius: 3 },
  cardStatusText: { fontSize: 13, color: Colors.labelSecondary },
})
