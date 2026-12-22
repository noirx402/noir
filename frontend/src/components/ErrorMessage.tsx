import { View, Text, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { TextAction } from '@/components/ui/List'
import { ErrorState } from '@/components/ui/ErrorState'
import { Colors, Spacing, Type, Layout } from '@/constants/theme'

interface ErrorMessageProps {
  title?: string
  message: string
  onRetry?: () => void
  retryLabel?: string
  variant?: 'inline' | 'card' | 'fullscreen'
}

/**
 * An error inside a screen that still works: `inline` (one line under a field)
 * or `card` (a grouped block with a retry). `fullscreen` is `ui/ErrorState`.
 */
export function ErrorMessage({
  title = 'Something went wrong',
  message,
  onRetry,
  retryLabel = 'Try again',
  variant = 'card',
}: ErrorMessageProps) {
  if (variant === 'inline') {
    return (
      <View style={styles.inline} accessibilityRole="alert" accessibilityLiveRegion="polite">
        <Ionicons name="alert-circle" size={16} color={Colors.danger} style={styles.inlineIcon} />
        <Text style={styles.inlineText}>{message}</Text>
      </View>
    )
  }

  if (variant === 'fullscreen') {
    return (
      <ErrorState
        icon="cloud-offline-outline"
        title={title}
        message={message}
        primary={onRetry ? { label: retryLabel, icon: 'refresh', onPress: onRetry } : undefined}
      />
    )
  }

  return (
    <View style={styles.card}>
      <View style={styles.cardRow} accessible accessibilityRole="alert" accessibilityLiveRegion="polite">
        <Ionicons name="alert-circle" size={20} color={Colors.danger} />
        <View style={styles.cardText}>
          <Text style={styles.cardTitle}>{title}</Text>
          <Text style={styles.cardMessage}>{message}</Text>
        </View>
      </View>
      {onRetry && (
        <View style={styles.cardRetry}>
          <TextAction label={retryLabel} icon="refresh" onPress={onRetry} />
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  inline: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, paddingVertical: Spacing.xs },
  inlineIcon: { marginTop: 1 },
  inlineText: { ...Type.footnote, color: Colors.danger, flex: 1 },
  card: { backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, overflow: 'hidden' },
  cardRow: { flexDirection: 'row', gap: 12, padding: Spacing.md },
  cardText: { flex: 1 },
  cardTitle: { ...Type.subhead, fontWeight: '600', color: Colors.white },
  cardMessage: { ...Type.footnote, marginTop: 2 },
  cardRetry: { borderTopWidth: Layout.hairline, borderTopColor: Colors.separator },
})
