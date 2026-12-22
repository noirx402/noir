import { View, Text, StyleSheet, StyleProp, ViewStyle } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { Colors, Type, FontScaleCap } from '@/constants/theme'

/**
 * iOS segmented control — Receive / Send / Tap to Pay mode pickers.
 * 44dp tall, translucent fill track, raised thumb on the selected segment.
 */
export function Segmented<T extends string>({ value, options, onChange, style }: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  style?: StyleProp<ViewStyle>
}) {
  return (
    <View style={[styles.segment, style]} accessibilityRole="tablist">
      {options.map((o) => (
        <PressableScale
          key={o.value}
          style={[styles.item, value === o.value && styles.itemOn]}
          onPress={() => onChange(o.value)}
          pressedOpacity={0.7}
          accessibilityRole="tab"
          accessibilityState={{ selected: value === o.value }}
        >
          <Text style={[styles.text, value === o.value && styles.textOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} maxFontSizeMultiplier={FontScaleCap.row}>{o.label}</Text>
        </PressableScale>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  segment: { flexDirection: 'row', padding: 2, borderRadius: 10, backgroundColor: Colors.fillTertiary },
  item: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingVertical: 6, paddingHorizontal: 6, borderRadius: 8 },
  itemOn: {
    backgroundColor: Colors.thumb,
    shadowColor: Colors.black, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.12, shadowRadius: 4, elevation: 1,
  },
  text: { ...Type.subhead, fontWeight: '500', color: Colors.white },
  textOn: { fontWeight: '600', color: Colors.white },
})
