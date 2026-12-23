import { View, Text, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { Button } from '@/components/Button'
import { Colors, Spacing, Type, Layout } from '@/constants/theme'

interface EmptyStateProps {
  icon?: keyof typeof Ionicons.glyphMap
  title: string
  description?: string
  actionLabel?: string
  onAction?: () => void
  testID?: string
}

/**
 * Neutral placeholder for empty lists (iOS "content unavailable" view):
 * a large secondary-label glyph, a title, one line of help, an optional
 * tinted action. No circles, no glow.
 */
export function EmptyState({
  icon = 'ellipse-outline',
  title,
  description,
  actionLabel,
  onAction,
  testID,
}: EmptyStateProps) {
  return (
    <View style={styles.container} testID={testID} accessibilityLiveRegion="polite">
      <Ionicons name={icon} size={48} color={Colors.labelSecondary} style={styles.icon} />
      <Text style={styles.title}>{title}</Text>
      {description ? <Text style={styles.desc}>{description}</Text> : null}
      {actionLabel && onAction && (
        <Button label={actionLabel} variant="tinted" size="small" onPress={onAction} style={styles.action} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing.xxl,
    paddingHorizontal: Layout.gutter + 8,
  },
  icon: { marginBottom: Spacing.md },
  title: { ...Type.title3, textAlign: 'center' },
  desc: { ...Type.subhead, textAlign: 'center', marginTop: 4, maxWidth: 300 },
  action: { marginTop: Spacing.md },
})

export default EmptyState
