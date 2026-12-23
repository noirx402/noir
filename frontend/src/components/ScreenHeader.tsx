import { View, Text, StyleSheet, Platform } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { PressableScale } from '@/components/brand/PressableScale'
import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import { Colors, Spacing, Type, Layout, FontScaleCap } from '@/constants/theme'
import { ReactNode } from 'react'

interface ScreenHeaderProps {
  title: string
  subtitle?: string
  showBack?: boolean
  onBackPress?: () => void
  rightAction?: ReactNode
  variant?: 'default' | 'large' | 'minimal'
  testID?: string
}

export function ScreenHeader({
  title,
  subtitle,
  showBack = true,
  onBackPress,
  rightAction,
  variant = 'default',
  testID,
}: ScreenHeaderProps) {
  const router = useRouter()

  const handleBack = () => {
    if (Platform.OS !== 'web') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    }
    if (onBackPress) {
      onBackPress()
    } else {
      router.back()
    }
  }

  // Large: iOS large-title layout — nav row (back + actions) with the title
  // left-aligned underneath (Type.largeTitle, Jost).
  if (variant === 'large') {
    return (
      <View style={styles.largeWrap} testID={testID}>
        <View style={styles.navRow}>
          {showBack ? (
            <PressableScale style={styles.backButton} onPress={handleBack} hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }} accessibilityRole="button" accessibilityLabel="Go back">
              <Ionicons name="chevron-back" size={28} color={Colors.goldText} />
            </PressableScale>
          ) : <View />}
          {rightAction}
        </View>
        <Text style={styles.largeTitle} numberOfLines={2} maxFontSizeMultiplier={FontScaleCap.display} accessibilityRole="header">{title}</Text>
        {subtitle && <Text style={styles.largeSubtitle} numberOfLines={2}>{subtitle}</Text>}
      </View>
    )
  }

  const containerStyle = [
    styles.container,
    variant === 'minimal' && styles.containerMinimal,
  ]

  const titleStyle = [
    styles.title,
    variant === 'minimal' && styles.titleMinimal,
  ]

  return (
    <View style={containerStyle} testID={testID}>
      <View style={styles.leftSection}>
        {showBack ? (
          <PressableScale
            style={styles.backButton}
            onPress={handleBack}
            hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons name="chevron-back" size={28} color={Colors.goldText} />
          </PressableScale>
        ) : (
          <View style={styles.backButton} />
        )}
      </View>

      <View style={styles.centerSection}>
        <Text style={titleStyle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={FontScaleCap.row} accessibilityRole="header">
          {title}
        </Text>
        {subtitle && (
          <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.row}>
            {subtitle}
          </Text>
        )}
      </View>

      <View style={styles.rightSection}>{rightAction || <View style={styles.backButton} />}</View>
    </View>
  )
}

const styles = StyleSheet.create({
  // iOS compact navigation bar: 44pt tall content, centred 17pt semibold title.
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
    minHeight: Layout.navBarHeight + Spacing.sm,
  },
  containerMinimal: {
    paddingVertical: 0,
  },
  leftSection: {
    width: 56,
    alignItems: 'flex-start',
  },
  centerSection: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.xs,
  },
  rightSection: {
    width: 56,
    alignItems: 'flex-end',
  },
  backButton: {
    minWidth: Layout.navBarHeight,
    height: Layout.navBarHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...Type.headline,
    color: Colors.white,
    textAlign: 'center',
  },
  titleMinimal: {
    ...Type.subhead,
    fontWeight: '600',
  },
  subtitle: {
    ...Type.caption1,
    color: Colors.labelSecondary,
    marginTop: 1,
    textAlign: 'center',
  },
  largeWrap: {
    paddingHorizontal: Layout.gutter,
    paddingBottom: Spacing.sm,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: Layout.navBarHeight,
    marginLeft: -Spacing.sm - 2,
  },
  largeTitle: {
    ...Type.largeTitle,
    color: Colors.white,
    marginTop: 2,
  },
  largeSubtitle: {
    ...Type.subhead,
    color: Colors.labelSecondary,
    marginTop: 4,
  },
})
