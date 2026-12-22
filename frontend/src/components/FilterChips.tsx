import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { Colors, Spacing, BorderRadius, FontScaleCap, Type, Layout } from '@/constants/theme'
import { TxFilter } from '@/types'

interface FilterChip {
  key: TxFilter
  label: string
}

interface FilterChipsProps {
  options: FilterChip[]
  selected: string
  onSelect: (key: TxFilter) => void
}

export function FilterChips({ options, selected, onSelect }: FilterChipsProps) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.container}
    >
      {options.map((opt) => {
        const isActive = selected === opt.key
        return (
          <PressableScale
            key={opt.key}
            style={[styles.chip, isActive && styles.chipActive]}
            onPress={() => onSelect(opt.key)}
            // Selection is conveyed only by colour otherwise, which a screen
            // reader cannot see.
            accessibilityRole="tab"
            accessibilityLabel={`${opt.label} filter`}
            accessibilityState={{ selected: isActive }}
          >
            <Text
              style={[styles.label, isActive && styles.labelActive]}
              maxFontSizeMultiplier={FontScaleCap.row}
            >
              {opt.label}
            </Text>
          </PressableScale>
        )
      })}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    gap: Spacing.sm,
    paddingVertical: Spacing.sm,
    // Inside the scroll content (not on the ScrollView) so chips line up with
    // the screen gutter yet still scroll edge-to-edge, and the last chip
    // keeps its right padding when scrolled to the end.
    paddingHorizontal: Layout.gutter,
  },
  chip: {
    paddingHorizontal: Spacing.md,
    minHeight: 36,
    justifyContent: 'center',
    borderRadius: BorderRadius.full,
    backgroundColor: Colors.fillTertiary,
  },
  chipActive: {
    backgroundColor: Colors.goldTint,
  },
  label: {
    ...Type.subhead,
    color: Colors.white,
    fontWeight: '500',
  },
  labelActive: {
    color: Colors.goldText,
    fontWeight: '600',
  },
})
