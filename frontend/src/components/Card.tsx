import { View, StyleSheet, StyleProp, ViewStyle } from 'react-native'
import { Colors, Spacing, Layout } from '@/constants/theme'

interface CardProps {
  children: React.ReactNode
  style?: StyleProp<ViewStyle>
  /** When true, adds a subtle gold border to highlight an active surface. */
  active?: boolean
}

/** Grouped surface (iOS secondarySystemGroupedBackground): #1C1C1E, radius 12, no border. */
export function Card({ children, style, active }: CardProps) {
  return (
    <View style={[styles.card, active && styles.active, style]}>{children}</View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.groupedBg,
    borderRadius: Layout.groupRadius,
    padding: Spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  active: {
    borderColor: Colors.gold,
  },
})

export default Card
