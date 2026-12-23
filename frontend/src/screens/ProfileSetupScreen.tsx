import { useRef, useState } from 'react'
import { markUnlocked } from '@/services/session'
import { View, Text, StyleSheet, TextInput, Keyboard, KeyboardAvoidingView, Platform, ScrollView } from 'react-native'
import { unlockCopy } from '@/lib/unlockCopy'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import * as Haptics from 'expo-haptics'
import { useKeyboardHeight } from '@/hooks/useKeyboardHeight'
import { Avatar } from '@/components/Avatar'
import { ScreenHeader } from '@/components/ScreenHeader'
import { useAppStore } from '@/store/useAppStore'
import { hasPassword, setPassword } from '@/services/appPassword'
import { resetTo } from '@/lib/resetTo'
import { renameAccount } from '@/services/accounts'
import { NewPasswordFields, isNewPasswordReady } from '@/components/NewPasswordFields'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { colorWithOpacity } from '@/constants/designTokens'
import { Button } from '@/components/Button'
import { ProcessingOverlay, afterOverlayPaints, stepsAt } from '@/components/flow/ProcessingOverlay'

const MAX_NAME = 32

/**
 * Last onboarding step, after the wallet exists: a display name and the
 * wallet password. The name only lives on this phone (receipts, greeting).
 * The password is the default unlock; phone unlock is an opt-in extra.
 */
export function ProfileSetupScreen() {
  const router = useRouter()
  const { user, setUser } = useAppStore()
  const [step, setStep] = useState<'name' | 'password'>('name')
  const [name, setName] = useState(user?.displayName && user.displayName !== 'My Wallet' ? user.displayName : '')
  const [pw, setPw] = useState('')
  const [confirm, setConfirm] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const inFlight = useRef(false)
  const keyboardUp = useKeyboardHeight() > 0

  const trimmed = name.trim()
  const canFinish = isNewPasswordReady(pw, confirm) && !saving

  const continueToPassword = () => {
    if (!trimmed) return
    Haptics.selectionAsync().catch(() => {})
    // Save the name now: if the app closes during the password step, it
    // reopens on "Create wallet password" and the name must not be lost.
    if (user) {
      setUser({ ...user, displayName: trimmed })
      // Home shows the account's own label, so give it the same name.
      if (user.stellarPublicKey) renameAccount(user.stellarPublicKey, trimmed).catch(() => {})
    }
    setStep('password')
  }

  const finish = async () => {
    if (!canFinish || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setError(null)
    // Password hashing blocks the JS thread for seconds: drop the keyboard and
    // give a slow phone time to put the progress screen up first.
    Keyboard.dismiss()
    await afterOverlayPaints()
    await new Promise((resolve) => setTimeout(resolve, 200))
    try {
      // First-time setup only. A wallet that has a password changes it in
      // Security settings, where the current one is asked for.
      if (await hasPassword()) throw new Error('This wallet already has a password. Change it in Security settings.')
      await setPassword(pw)
      // Just created or imported, with the password set in this flow.
      markUnlocked()
      if (user) {
        setUser({ ...user, displayName: trimmed })
        // Awaited, so Home reads the new name on its first load.
        if (user.stellarPublicKey) await renameAccount(user.stellarPublicKey, trimmed).catch(() => {})
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      resetTo(router, '/(tabs)')
    } catch (e: any) {
      setError(e?.message ?? 'Could not save your password. Try again.')
      setSaving(false)
      inFlight.current = false
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader
        variant="large"
        title={step === 'name' ? 'Add your name' : 'Create a password'}
        showBack={step === 'password'}
        onBackPress={() => setStep('name')}
        rightAction={
          <View style={styles.progress} accessible accessibilityLabel={`Step ${step === 'name' ? 1 : 2} of 2`}>
            <View style={[styles.progressBar, styles.progressOn]} />
            <View style={[styles.progressBar, step === 'password' && styles.progressOn]} />
          </View>
        }
      />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView style={styles.flex} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {step === 'name' ? (
            <>
              <Text style={styles.lead}>Shown when you ask someone for a payment. It’s never written to the blockchain.</Text>
              <View style={styles.avatarStage}>
                <Avatar name={trimmed || undefined} size={72} />
              </View>

              <View style={[styles.field, !!trimmed && styles.fieldActive]}>
                <Ionicons name="person-outline" size={18} color={trimmed ? Colors.gold : Colors.mutedWhite} />
                <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
                  style={styles.input}
                  value={name}
                  onChangeText={setName}
                  placeholder="Display name"
                  placeholderTextColor={Colors.labelTertiary}
                  maxLength={MAX_NAME}
                  autoFocus
                  autoCapitalize="words"
                  autoCorrect={false}
                  returnKeyType="next"
                  onSubmitEditing={continueToPassword}
                  accessibilityLabel="Display name"
                />
                <Text style={styles.counter}>{name.length}/{MAX_NAME}</Text>
              </View>
            </>
          ) : (
            <>
              {/* Gone while typing, so both fields and the hint fit above the keyboard. */}
              {!keyboardUp && (
                <Text style={styles.lead}>
                  You’ll use it to unlock Noir. You can also turn on {unlockCopy.setupHint} in Security settings.
                </Text>
              )}

              <NewPasswordFields
                pw={pw}
                confirm={confirm}
                onChangePw={(v) => { setError(null); setPw(v) }}
                onChangeConfirm={(v) => { setError(null); setConfirm(v) }}
                onSubmit={finish}
              />
              {!!error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}

              <View style={styles.note}>
                <Ionicons name="information-circle-outline" size={16} color={Colors.mutedWhite} />
                <Text style={styles.noteText}>
                  This is not your recovery phrase. If you forget it, restore the wallet with your 12-word recovery phrase.
                </Text>
              </View>
            </>
          )}
        </ScrollView>

        <View style={styles.footer}>
          {step === 'name' ? (
            <Button label="Continue" onPress={continueToPassword} disabled={!trimmed} fullWidth />
          ) : (
            <Button label={saving ? 'Securing…' : 'Finish setup'} onPress={finish} disabled={!canFinish} loading={saving} fullWidth />
          )}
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
  progress: { flexDirection: 'row', gap: 6 },
  progressBar: { width: 32, height: 4, borderRadius: 2, backgroundColor: Colors.fill },
  progressOn: { backgroundColor: Colors.gold },
  body: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.lg },
  lead: { ...Type.body, color: Colors.labelSecondary, marginBottom: Spacing.lg },
  avatarStage: { alignItems: 'center', marginBottom: Spacing.lg },
  field: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, borderWidth: 1, borderColor: 'transparent',
    paddingHorizontal: Spacing.md, minHeight: 54, marginBottom: Spacing.md,
  },
  fieldActive: { borderColor: colorWithOpacity(Colors.gold, 0.6) },
  input: { flex: 1, color: Colors.white, fontSize: Type.body.fontSize, paddingVertical: Spacing.md },
  counter: { ...Type.footnote, ...Type.num },
  error: { ...Type.footnote, color: Colors.danger, marginBottom: Spacing.md },
  note: { flexDirection: 'row', gap: Spacing.sm },
  noteText: { ...Type.footnote, flex: 1 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
