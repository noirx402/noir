import { useState } from 'react'
import { usePreventScreenCapture } from 'expo-screen-capture'
import { View, Text, StyleSheet, TextInput, ScrollView, KeyboardAvoidingView, Platform } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { addFoundAccounts, addImportedWallet, findMoreAccounts } from '@/services/accounts'
import { walletService, WalletKeys } from '@/services/wallet'
import { ProcessingOverlay, afterOverlayPaints, stepsAt } from '@/components/flow/ProcessingOverlay'

interface ImportWalletScreenProps {
  /** `moreAccounts`: further accounts of the phrase found on Stellar and listed too. */
  onComplete: (keys: WalletKeys, moreAccounts: number) => void | Promise<void>
  onBack: () => void
}

export function ImportWalletScreen({ onComplete, onBack }: ImportWalletScreenProps) {
  // The phrase is on screen while it is typed: block screenshots and screen
  // recording here, as the screens that show a new phrase do.
  usePreventScreenCapture('import-wallet')
  const [input, setInput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [stage, setStage] = useState(0)

  const handleImport = async () => {
    setError(null)
    const phrase = input.trim().toLowerCase()

    if (!walletService.validateMnemonic(phrase)) {
      setError('That recovery phrase isn’t valid. Check the spelling and the order of the words.')
      return
    }

    setStage(0)
    setLoading(true)
    // Put the full-screen progress up before CPU-heavy key derivation blocks the JS thread.
    await afterOverlayPaints()
    try {
      const label = `Wallet ${1 + (await walletService.getWalletList()).length}`
      const keys = await walletService.deriveKeys(phrase, label)
      setStage(1)
      // Keeps the current wallet (parked) instead of overwriting its keys.
      await addImportedWallet(keys)
      setStage(2)
      // The phrase's other accounts, if it has any. Never fails the import.
      const more = await findMoreAccounts(phrase).then(addFoundAccounts).catch(() => 0)
      setStage(3)
      await onComplete(keys, more)
    } catch (e: any) {
      setError(e.message || 'Couldn’t import the wallet. Try again.')
      setLoading(false)
    }
  }

  const wordCount = input.trim().split(/\s+/).filter(Boolean).length

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader variant="large" title="Import a wallet" onBackPress={onBack} />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView style={styles.flex} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <Text style={styles.lead}>Enter your 12- or 24-word recovery phrase, with a space between words.</Text>

          <View style={styles.inputBox}>
            <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
              style={styles.input}
              value={input}
              onChangeText={(t) => { setInput(t); setError(null) }}
              placeholder="Recovery phrase"
              placeholderTextColor={Colors.labelTertiary}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              // Keep the words out of the keyboard's learned suggestions and
              // out of autofill: a keyboard that learns them can offer them later.
              spellCheck={false}
              autoComplete="off"
              importantForAutofill="no"
              keyboardType={Platform.OS === 'android' ? 'visible-password' : 'default'}
              textAlignVertical="top"
              accessibilityLabel="Recovery phrase"
            />
            <Text style={styles.wordCount}>{wordCount === 1 ? '1 word' : `${wordCount} words`}</Text>
          </View>

          {error ? <ErrorMessage message={error} variant="inline" /> : null}
        </ScrollView>

        <View style={styles.footer}>
          <Button label="Import wallet" loading={loading} onPress={handleImport} disabled={wordCount < 12 || loading} fullWidth />
        </View>
      </KeyboardAvoidingView>

      <ProcessingOverlay
        visible={loading}
        title="Importing your wallet"
        subtitle="Restoring your Stellar keys from your recovery phrase."
        steps={stepsAt(['Deriving your keys', 'Encrypting them on this phone', 'Looking for more accounts', 'Getting your wallet ready'], stage)}
        footnote="Keep the app open. Your phrase and keys never leave this phone."
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  body: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingBottom: Spacing.lg },
  lead: { ...Type.body, color: Colors.labelSecondary, marginBottom: Spacing.lg },
  inputBox: { backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, marginBottom: Spacing.sm, overflow: 'hidden' },
  input: { ...Type.body, lineHeight: 26, padding: Spacing.md, minHeight: 120 },
  wordCount: { ...Type.footnote, ...Type.num, textAlign: 'right', paddingHorizontal: Spacing.md, paddingBottom: 12 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
