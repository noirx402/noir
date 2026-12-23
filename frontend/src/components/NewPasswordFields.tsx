import { useRef, useState } from 'react'
import { View, Text, StyleSheet, TextInput } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { PressableScale } from '@/components/brand/PressableScale'
import { passwordStrength, passwordProblem, MIN_PASSWORD_LENGTH } from '@/services/appPassword'
import { Colors, Spacing, Type, Layout, FontScaleCap } from '@/constants/theme'
import { colorWithOpacity } from '@/constants/designTokens'

const STRENGTH = {
  weak: { label: 'Weak', color: Colors.danger, segments: 1 },
  fair: { label: 'Good', color: Colors.warning, segments: 2 },
  strong: { label: 'Strong', color: Colors.success, segments: 3 },
} as const

/** True once the new password is acceptable and both fields match. */
export function isNewPasswordReady(pw: string, confirm: string): boolean {
  return pw.length > 0 && !passwordProblem(pw) && confirm === pw
}

/**
 * New password + confirmation with a strength meter. Shared by onboarding
 * (profile setup) and the create / change password screen.
 */
export function NewPasswordFields({ pw, confirm, onChangePw, onChangeConfirm, onSubmit, autoFocus = true }: {
  pw: string
  confirm: string
  onChangePw: (v: string) => void
  onChangeConfirm: (v: string) => void
  onSubmit: () => void
  autoFocus?: boolean
}) {
  const [showPw, setShowPw] = useState(false)
  const confirmRef = useRef<TextInput>(null)
  const strength = passwordStrength(pw)
  const problem = pw ? passwordProblem(pw) : null
  const mismatch = confirm.length > 0 && confirm !== pw
  const matched = confirm.length > 0 && confirm === pw

  return (
    <>
      <View style={[styles.field, !!pw && (problem ? styles.fieldWarn : styles.fieldActive)]}>
        <Ionicons name="lock-closed-outline" size={18} color={pw && !problem ? Colors.gold : Colors.mutedWhite} />
        <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
          key={`pw-${showPw}`}
          style={styles.input}
          value={pw}
          onChangeText={onChangePw}
          placeholder={`Password (${MIN_PASSWORD_LENGTH}+ characters)`}
          placeholderTextColor={Colors.mutedWhite}
          secureTextEntry={!showPw}
          autoFocus={autoFocus}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="newPassword"
          returnKeyType="next"
          onSubmitEditing={() => confirmRef.current?.focus()}
          accessibilityLabel="Password"
        />
        <PressableScale onPress={() => setShowPw((v) => !v)} hitSlop={12} accessibilityRole="button" accessibilityLabel={showPw ? 'Hide password' : 'Show password'}>
          <Ionicons name={showPw ? 'eye-off-outline' : 'eye-outline'} size={20} color={Colors.mutedWhite} />
        </PressableScale>
      </View>

      <View style={[styles.field, mismatch ? styles.fieldWarn : matched ? styles.fieldActive : null]}>
        <Ionicons
          name={matched ? 'checkmark-circle' : 'lock-closed-outline'}
          size={18}
          color={matched ? Colors.success : Colors.mutedWhite}
        />
        <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
          key={`confirm-${showPw}`}
          ref={confirmRef}
          style={styles.input}
          value={confirm}
          onChangeText={onChangeConfirm}
          placeholder="Confirm password"
          placeholderTextColor={Colors.mutedWhite}
          secureTextEntry={!showPw}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="newPassword"
          returnKeyType="done"
          onSubmitEditing={onSubmit}
          accessibilityLabel="Confirm password"
        />
      </View>
      {/* One line of help in a slot that is always there, below both fields:
          typing never moves a field, and the slot stays above the keyboard. */}
      <View style={styles.hint} accessibilityLiveRegion="polite">
        {mismatch && !problem ? (
          <Text style={styles.error} numberOfLines={2} maxFontSizeMultiplier={FontScaleCap.row}>Passwords don’t match</Text>
        ) : pw.length > 0 ? (
          <View style={styles.meterRow} accessible accessibilityLabel={`Password strength: ${STRENGTH[strength].label}${problem ? `. ${problem}` : ''}`}>
            {[1, 2, 3].map((i) => (
              <View key={i} style={[styles.meterSeg, i <= STRENGTH[strength].segments && { backgroundColor: STRENGTH[strength].color }]} />
            ))}
            <Text style={[styles.meterLabel, { color: STRENGTH[strength].color }]} numberOfLines={2} maxFontSizeMultiplier={FontScaleCap.row}>{problem ?? STRENGTH[strength].label}</Text>
          </View>
        ) : (
          <Text style={styles.rule} numberOfLines={2} maxFontSizeMultiplier={FontScaleCap.row}>Use {MIN_PASSWORD_LENGTH} or more characters, with letters and numbers.</Text>
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  field: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, borderWidth: 1, borderColor: 'transparent',
    paddingHorizontal: Spacing.md, minHeight: 54, marginBottom: 12,
  },
  fieldActive: { borderColor: colorWithOpacity(Colors.gold, 0.6) },
  fieldWarn: { borderColor: colorWithOpacity(Colors.danger, 0.6) },
  input: { flex: 1, color: Colors.white, fontSize: Type.body.fontSize, paddingVertical: Spacing.md },
  meterRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  meterSeg: { flex: 1, height: 4, borderRadius: 2, backgroundColor: Colors.borderGrey },
  meterLabel: { ...Type.footnote, fontWeight: '600', marginLeft: Spacing.sm, minWidth: 90, flexShrink: 0, maxWidth: '75%', textAlign: 'right' },
  hint: { minHeight: 36, justifyContent: 'center', marginTop: -Spacing.xs, marginBottom: Spacing.sm },
  rule: { ...Type.footnote },
  error: { ...Type.footnote, color: Colors.danger },
})
