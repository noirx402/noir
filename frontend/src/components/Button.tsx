import { Text, StyleSheet, View, StyleProp, ViewStyle } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { PressableScale } from '@/components/brand/PressableScale'
import * as Haptics from 'expo-haptics'
import { Colors, Spacing, Type, Layout } from '@/constants/theme'
import { VerifyingPulse } from '@/components/brand/VerifyingPulse'

/**
 * Apple-style button variants (DESIGN.md §6):
 * - `primary`  filled gold, dark label — the one main action on a screen
 * - `secondary` / `tinted`  gold at ~16% with a gold label
 * - `gray`     neutral fill, white label (Cancel, neutral alternatives)
 * - `ghost` / `plain`  text only, gold label
 * - `danger`   filled red, white label; `success` filled green, dark label
 */
type ButtonVariant = 'primary' | 'secondary' | 'tinted' | 'gray' | 'ghost' | 'plain' | 'danger' | 'success'
type ButtonSize = 'small' | 'medium' | 'large'

interface ButtonProps {
  label: string
  onPress?: () => void
  disabled?: boolean
  loading?: boolean
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: keyof typeof Ionicons.glyphMap
  iconPosition?: 'left' | 'right'
  fullWidth?: boolean
  hapticFeedback?: boolean
  accessibilityLabel?: string
  accessibilityHint?: string
  style?: StyleProp<ViewStyle>
  testID?: string
}

export function Button({
  label,
  onPress,
  disabled,
  loading,
  variant = 'primary',
  size = 'medium',
  icon,
  iconPosition = 'left',
  fullWidth = false,
  hapticFeedback = true,
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: ButtonProps) {
  const isDisabled = disabled || loading


  const handlePress = () => {
    if (isDisabled || !onPress) return
    
    // Provide haptic feedback
    if (hapticFeedback) {
      if (variant === 'danger') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
      }
    }
    
    onPress()
  }

  const labelColor = (() => {
    // A loading button keeps its own colours, so the pulse is visible at once.
    if (disabled && !loading) return Colors.labelTertiary
    switch (variant) {
      case 'primary':
        return Colors.onGold
      case 'secondary':
      case 'tinted':
      case 'ghost':
      case 'plain':
        return Colors.goldText
      // White on the green fill is barely readable (1.9:1); the dark label is 9:1.
      case 'success':
        return Colors.onGold
      default:
        return Colors.white
    }
  })()
  const getIconColor = () => labelColor

  const iconSize = size === 'small' ? 16 : 20

  return (
    <View style={fullWidth ? styles.fullWidth : undefined}>
      <PressableScale
        pressedScale={0.97}
        pressedOpacity={0.8}
        style={[
          styles.base,
          styles[variant],
          styles[size],
          isDisabled && styles.disabled,
          disabled && !loading && variant !== 'ghost' && variant !== 'plain' && styles.disabledFill,
          fullWidth && styles.fullWidth,
          style,
        ]}
        onPress={handlePress}
        disabled={isDisabled}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: isDisabled, busy: loading }}
        testID={testID}
      >
        {loading ? (
          <VerifyingPulse size={size === 'small' ? 16 : 20} color={variant === 'primary' ? Colors.onGold : labelColor} />
        ) : (
          <View style={styles.inner}>
            {icon && iconPosition === 'left' && (
              <Ionicons name={icon} size={iconSize} color={getIconColor()} />
            )}
            <Text
              style={[styles.label, styles[`${size}Label`], { color: labelColor }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.85}
            >
              {label}
            </Text>
            {icon && iconPosition === 'right' && (
              <Ionicons name={icon} size={iconSize} color={getIconColor()} />
            )}
          </View>
        )}
      </PressableScale>
    </View>
  )
}

const styles = StyleSheet.create({
  base: {
    borderRadius: Layout.buttonRadius,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
  },

  // Variants
  primary: { backgroundColor: Colors.gold },
  secondary: { backgroundColor: Colors.goldTint },
  tinted: { backgroundColor: Colors.goldTint },
  gray: { backgroundColor: Colors.fillTertiary },
  ghost: { backgroundColor: 'transparent' },
  plain: { backgroundColor: 'transparent' },
  danger: { backgroundColor: Colors.danger },
  success: { backgroundColor: Colors.success },

  // Sizes (iOS: small capsule-ish 36, standard 50, large 56)
  small: {
    minHeight: Layout.buttonHeightSmall,
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 10,
  },
  medium: {
    minHeight: Layout.buttonHeight,
    paddingVertical: 12,
    paddingHorizontal: Spacing.lg - 4,
  },
  large: {
    minHeight: 56,
    paddingVertical: 14,
    paddingHorizontal: Spacing.lg,
  },

  // States
  disabled: {
    opacity: 1,
  },
  /** iOS disabled filled button: neutral fill, tertiary label. */
  disabledFill: {
    backgroundColor: Colors.fillTertiary,
  },
  fullWidth: {
    width: '100%',
  },

  inner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    maxWidth: '100%',
  },

  // System font, sentence case (DESIGN.md → Buttons)
  label: {
    ...Type.headline,
    flexShrink: 1,
    textAlign: 'center',
  },
  smallLabel: {
    ...Type.subhead,
    fontWeight: '600',
  },
  mediumLabel: {},
  largeLabel: {},
})
