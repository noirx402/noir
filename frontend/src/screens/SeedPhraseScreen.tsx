import { useState, useEffect } from 'react'
import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { ScreenHeader } from '@/components/ScreenHeader'
import { addImportedWallet } from '@/services/accounts'
import { walletService, WalletKeys } from '@/services/wallet'
import { usePreventScreenCapture } from 'expo-screen-capture'
import { logger } from '@/lib/logger'
import { ProcessingOverlay, afterOverlayPaints, stepsAt } from '@/components/flow/ProcessingOverlay'

interface SeedPhraseScreenProps {
  onNext: (keys: WalletKeys) => void | Promise<void>
  onBack: () => void
}

export function SeedPhraseScreen({ onNext, onBack }: SeedPhraseScreenProps) {
  // Blocks screenshots and screen recording while this screen is mounted. The
  // recovery phrase is the wallet — a screenshot puts it in the photo library,
  // which syncs to the cloud.
  usePreventScreenCapture('seed-phrase')

  const [phrase, setPhrase] = useState<string[]>([])
  const [revealed, setRevealed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [stage, setStage] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    walletService.generateMnemonic().then((m) => setPhrase(m.split(' ')))
  }, [])

  const handleConfirm = async () => {
    // Guard against a double-tap firing this twice before React re-renders the
    // button into its disabled/loading state.
    if (loading) return
    setStage(0)
    setFailed(false)
    setLoading(true)
    // Key derivation is CPU-heavy and blocks the JS thread — put the
    // full-screen progress up first so the app never looks frozen.
    await afterOverlayPaints()
    try {
      const keys = await walletService.deriveKeys(phrase.join(' '), 'My Wallet')
      setStage(1)
      // Keeps any wallet already on the phone (parked) instead of overwriting it.
      await addImportedWallet(keys)
      setStage(2)
      await onNext(keys)
    } catch (e) {
      logger.error('Failed to save keys:', e)
      setFailed(true)
      setLoading(false)
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader variant="large" title="Your recovery phrase" onBackPress={onBack} />
      <ScrollView style={styles.flex} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <Text style={styles.lead}>
          Write down these 12 words in order and keep them offline. They’re the only way back into your wallet.
        </Text>

        <View style={styles.phraseBox}>
          {!revealed ? (
            <PressableScale
              style={styles.revealBtn}
              onPress={() => setRevealed(true)}
              disabled={phrase.length === 0}
              accessibilityLabel="Reveal recovery phrase"
            >
              <Ionicons name="eye-outline" size={28} color={Colors.goldText} />
              <Text style={styles.revealText}>Tap to reveal</Text>
              <Text style={styles.revealHint}>Make sure nobody can see your screen.</Text>
            </PressableScale>
          ) : (
            <View style={styles.phraseGrid}>
              {phrase.map((word, i) => (
                <View key={i} style={styles.wordRow} accessible accessibilityLabel={`Word ${i + 1}, ${word}`}>
                  <Text style={styles.wordNum}>{i + 1}</Text>
                  <Text style={styles.word} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{word}</Text>
                </View>
              ))}
            </View>
          )}
        </View>

        <View style={styles.note}>
          <Ionicons name="shield-outline" size={18} color={Colors.warning} />
          <Text style={styles.noteText}>
            Anyone with these words can take your funds. Screenshots and copying are blocked here, so use pen and paper.
          </Text>
        </View>
      </ScrollView>

      <View style={styles.footer}>
        {failed && <ErrorMessage variant="inline" message="Couldn’t save the wallet on this phone. Try again." />}
        <Button label="I’ve written it down" onPress={handleConfirm} loading={loading} disabled={!revealed} fullWidth />
      </View>

      <ProcessingOverlay
        visible={loading}
        title="Generating your wallet"
        subtitle="Creating your Stellar keys from your recovery phrase."
        steps={stepsAt(GENERATE_STEPS, stage)}
        footnote="Keep the app open — this happens on your phone, nothing is sent anywhere."
      />
    </SafeAreaView>
  )
}

const GENERATE_STEPS = ['Deriving your keys', 'Encrypting them on this phone', 'Getting your wallet ready']

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  body: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingBottom: Spacing.lg },
  lead: { ...Type.body, color: Colors.labelSecondary, marginBottom: Spacing.lg },
  phraseBox: { backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, padding: Spacing.md, minHeight: 264, justifyContent: 'center' },
  revealBtn: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.xs },
  revealText: { ...Type.headline, color: Colors.goldText, marginTop: Spacing.xs },
  revealHint: { ...Type.footnote, textAlign: 'center' },
  // Two columns: room for the longest BIP39 words (8 letters), so none wraps.
  phraseGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  wordRow: { flexDirection: 'row', alignItems: 'baseline', width: '50%', paddingVertical: Spacing.sm, paddingRight: Spacing.sm, gap: Spacing.sm },
  wordNum: { ...Type.footnote, ...Type.num, minWidth: 20, textAlign: 'right' },
  word: { ...Type.headline, flex: 1 },
  note: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.md, paddingHorizontal: Layout.gutter },
  noteText: { ...Type.footnote, flex: 1 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
