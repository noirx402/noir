import { useLayoutEffect, useRef } from 'react'
import { View, Text, StyleSheet, Platform, useWindowDimensions } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import { Colors, Spacing, FontScaleCap, Type } from '@/constants/theme'
import { applyKeypadKey, type KeypadKey } from '@/lib/keypadInput'

interface NumericKeypadProps {
  value: string
  onChangeValue: (val: string) => void
  maxDigits?: number
  hapticFeedback?: boolean
  /**
   * Dims the keypad and ignores presses. The caller (e.g. lock.tsx while a
   * PIN hash is running) already ignores input during this window, but with
   * no visual change the keys look fully live — tapping them does nothing,
   * which reads as the screen having frozen. Dimming makes the "busy, please
   * wait" state visible instead of silent.
   */
  disabled?: boolean
  /**
   * Amount entry: the bottom-left key becomes a decimal point, and input
   * follows `applyKeypadKey` (one point, max 7 decimals, no leading zeros).
   * Off by default so PIN pads keep accepting a leading 0.
   */
  allowDecimal?: boolean
}

const digitRows = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
]

export function NumericKeypad({
  value,
  onChangeValue,
  maxDigits = 8,
  hapticFeedback = true,
  disabled = false,
  allowDecimal = false,
}: NumericKeypadProps) {
  const keys = [...digitRows, [allowDecimal ? '.' : 'clear', '0', 'backspace']]
  // Short screens (< 700dp tall, e.g. a 360×640 phone with the nav bar) get
  // 52dp keys so the amount, keypad and button all fit without scrolling.
  const { height: windowHeight } = useWindowDimensions()
  const keyHeight = windowHeight < 700 ? 52 : windowHeight < 780 ? 56 : 60
  // Two quick taps can land before the first one re-renders. Building on the
  // last value sent, not the last one drawn, keeps both digits.
  // A re-render can carry a value from an earlier tap (fast taps queue several
  // renders): skip values this keypad sent and has since moved past. Any other
  // value came from outside (Max, a cleared form) and replaces ours.
  const latest = useRef(value)
  const pending = useRef<string[]>([])
  useLayoutEffect(() => {
    const i = pending.current.indexOf(value)
    if (i === -1) { pending.current = []; latest.current = value; return }
    pending.current = pending.current.slice(i + 1)
    if (pending.current.length === 0) latest.current = value
  }, [value])
  const change = (next: string) => {
    latest.current = next
    pending.current.push(next)
    onChangeValue(next)
  }
  const handlePress = (key: string) => {
    if (disabled) return
    const current = latest.current

    // Haptic feedback
    if (hapticFeedback && Platform.OS !== 'web') {
      if (key === 'clear' || key === 'backspace') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
      }
    }

    if (allowDecimal) {
      change(applyKeypadKey(current, key as KeypadKey, { maxDigits }))
      return
    }
    if (key === 'clear') {
      change('')
      return
    }
    if (key === 'backspace') {
      change(current.slice(0, -1))
      return
    }
    if (current.length >= maxDigits) return
    change(current + key)
  }

  return (
    <View style={[styles.container, disabled && styles.containerDisabled]}>
      {keys.map((row, rowIdx) => (
        <View key={rowIdx} style={styles.row}>
          {row.map((key) => {
            if (key === 'clear') {
              return (
                <PressableScale
                  key={key}
                  style={[styles.key, { height: keyHeight }, styles.specialKey]}
                  onPress={() => handlePress(key)}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityLabel="Clear all"
                  accessibilityState={{ disabled }}
                >
                  <Text style={styles.specialKeyText} maxFontSizeMultiplier={FontScaleCap.keypad}>
                    Clear
                  </Text>
                </PressableScale>
              )
            }
            if (key === '.') {
              return (
                <PressableScale
                  key={key}
                  style={[styles.key, { height: keyHeight }]}
                  onPress={() => handlePress(key)}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityLabel="Decimal point"
                  accessibilityState={{ disabled }}
                >
                  <Text style={styles.keyText} maxFontSizeMultiplier={FontScaleCap.keypad}>.</Text>
                </PressableScale>
              )
            }
            if (key === 'backspace') {
              return (
                <PressableScale
                  key={key}
                  style={[styles.key, { height: keyHeight }]}
                  onPress={() => handlePress(key)}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityLabel="Delete last digit"
                  accessibilityState={{ disabled }}
                >
                  <Ionicons name="backspace-outline" size={26} color={Colors.white} />
                </PressableScale>
              )
            }
            return (
              <PressableScale
                key={key}
                style={[styles.key, { height: keyHeight }]}
                onPress={() => handlePress(key)}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={`Digit ${key}`}
                accessibilityState={{ disabled }}
              >
                <Text style={styles.keyText} maxFontSizeMultiplier={FontScaleCap.keypad}>
                  {key}
                </Text>
              </PressableScale>
            )
          })}
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: Spacing.md,
    paddingBottom: Spacing.xs,
  },
  containerDisabled: {
    opacity: 0.45,
  },
  // Flat keys (wallet-app convention): no discs, just a generous hit area.
  row: {
    flexDirection: 'row',
  },
  key: {
    flex: 1,
    height: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // iOS keypad digits: system font, large and regular weight.
  keyText: {
    fontSize: 28,
    fontWeight: '400',
    color: Colors.white,
    fontVariant: ['tabular-nums'],
  },
  specialKey: {},
  specialKeyText: {
    ...Type.subhead,
    fontWeight: '500',
    color: Colors.labelSecondary,
  },
})
