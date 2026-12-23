import { useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, TextInput, Keyboard, KeyboardAvoidingView, Platform, ScrollView } from 'react-native'
import { unlockCopy } from '@/lib/unlockCopy'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import { useKeyboardHeight } from '@/hooks/useKeyboardHeight'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { NewPasswordFields, isNewPasswordReady } from '@/components/NewPasswordFields'
import { hasPassword, setPassword, verifyPassword } from '@/services/appPassword'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { colorWithOpacity } from '@/constants/designTokens'
import { ProcessingOverlay, afterOverlayPaints, stepsAt } from '@/components/flow/ProcessingOverlay'

/**
 * Create or change the wallet password.
 *
 * Reached from Security settings (create / change, can back out) and on open
 * for a wallet made before passwords existed (create only, cannot back out —
 * there is nothing else to unlock with). Changing requires the current one.
 */
export function CreatePasswordScreen({ onDone, onBack }: { onDone: () => void; onBack?: () => void }) {
  const [isChange, setIsChange] = useState<boolean | null>(null)
  const [current, setCurrent] = useState('')
  const [pw, setPw] = useState('')
  const [confirm, setConfirm] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    hasPassword().then((existing) => { if (!cancelled) setIsChange(existing) })
    return () => { cancelled = true }
  }, [])

  const canSave = isNewPasswordReady(pw, confirm) && (!isChange || current.length > 0) && !saving

  const inFlight = useRef(false)
  const keyboardUp = useKeyboardHeight() > 0
  const save = async () => {
    if (!canSave || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setError(null)
    // Password hashing blocks the JS thread for seconds: drop the keyboard and
    // give a slow phone time to put the progress screen up first.
    Keyboard.dismiss()
    await afterOverlayPaints()
    await new Promise((resolve) => setTimeout(resolve, 200))
    try {
      if (isChange) {
        const result = await verifyPassword(current)
        if (!result.ok) {
          setCurrent('')
          setError(result.retryAfterMs > 0
            ? `Too many attempts. Try again in ${Math.ceil(result.retryAfterMs / 1000)}s.`
            : 'Current password is incorrect')
          setSaving(false)
          return
        }
      }
      await setPassword(pw)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      onDone()
    } catch (e: any) {
      setError(e?.message ?? 'Could not save your password. Try again.')
      setSaving(false)
    } finally {
      inFlight.current = false
    }
  }

  if (isChange === null) return <View style={styles.container} />

  return (
    <SafeAreaView style={styles.container}>
      {/* A pushed settings screen gets the compact bar; the forced first-run one looks like onboarding. */}
      <ScreenHeader
        variant={onBack ? 'default' : 'large'}
        title={isChange ? 'Change password' : 'Create a password'}
        showBack={!!onBack}
        onBackPress={onBack}
      />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView style={styles.flex} contentContainerStyle={[styles.body, !!onBack && styles.bodyPushed]} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {/* Gone while typing, so the fields and the hint fit above the keyboard. */}
          {!keyboardUp && (
            <Text style={styles.lead}>
              {isChange
                ? 'Enter your current password, then choose a new one.'
                : `You’ll use it to unlock Noir. You can also turn on ${unlockCopy.setupHint} in Security settings.`}
            </Text>
          )}

          {isChange && (
            <View style={[styles.field, !!current && styles.fieldActive]}>
              <Ionicons name="lock-open-outline" size={18} color={current ? Colors.gold : Colors.mutedWhite} />
              <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
                style={styles.input}
                value={current}
                onChangeText={(v) => { setError(null); setCurrent(v) }}
                placeholder="Current password"
                placeholderTextColor={Colors.labelTertiary}
                secureTextEntry
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                textContentType="password"
                accessibilityLabel="Current password"
              />
            </View>
          )}

          <NewPasswordFields
            pw={pw}
            confirm={confirm}
            onChangePw={(v) => { setError(null); setPw(v) }}
            onChangeConfirm={(v) => { setError(null); setConfirm(v) }}
            onSubmit={save}
            autoFocus={!isChange}
          />
          {!!error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}

          <View style={styles.note}>
            <Ionicons name="information-circle-outline" size={16} color={Colors.mutedWhite} />
            <Text style={styles.noteText}>
              This is not your recovery phrase. If you forget it, restore the wallet with your 12-word recovery phrase.
            </Text>
          </View>
        </ScrollView>

        <View style={styles.footer}>
          <Button label={saving ? 'Securing…' : isChange ? 'Change password' : 'Save password'} onPress={save} disabled={!canSave} loading={saving} fullWidth />
        </View>
      </KeyboardAvoidingView>

      <ProcessingOverlay
        visible={saving}
        title="Securing your wallet"
        subtitle="Locking your wallet with your new password."
        steps={stepsAt(['Hardening your password', 'Saving on this phone'], 0)}
        footnote="Keep the app open — this takes a few seconds on your phone."
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  body: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.lg },
  bodyPushed: { paddingTop: Spacing.sm },
  lead: { ...Type.body, color: Colors.labelSecondary, marginBottom: Spacing.lg },
  field: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, borderWidth: 1, borderColor: 'transparent',
    paddingHorizontal: Spacing.md, minHeight: 54, marginBottom: Spacing.md,
  },
  fieldActive: { borderColor: colorWithOpacity(Colors.gold, 0.6) },
  input: { flex: 1, color: Colors.white, fontSize: Type.body.fontSize, paddingVertical: Spacing.md },
  error: { ...Type.footnote, color: Colors.danger, marginBottom: Spacing.md },
  note: { flexDirection: 'row', gap: Spacing.sm },
  noteText: { ...Type.footnote, flex: 1 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
