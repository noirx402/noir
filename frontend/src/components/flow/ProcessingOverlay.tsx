import { Modal, View, Text, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, Type, Layout } from '@/constants/theme'
import { NfcScanPulse } from '@/components/brand/NfcScanPulse'
import { VerifyingPulse } from '@/components/brand/VerifyingPulse'
import { Button } from '@/components/Button'

export interface ProcessingStep {
  label: string
  state: 'done' | 'active' | 'pending'
}

interface ProcessingOverlayProps {
  visible: boolean
  /** "nfc" while waiting for a card tap; "verify" while talking to the chain. */
  variant?: 'nfc' | 'verify'
  title: string
  subtitle?: string
  steps?: ProcessingStep[]
  /** Bottom line. Defaults to the Stellar note; local work (keys, password) passes its own. */
  footnote?: string
  /**
   * Offers a Cancel button, also run by the phone's Back. Pass it while
   * waiting for a card tap (stop the read there); leave it out while signing
   * or submitting, which can't be called back.
   */
  onCancel?: () => void
}

/**
 * Build a step list from labels and the index of the active one
 * (everything before it is done, everything after is pending).
 */
export function stepsAt(labels: string[], active: number): ProcessingStep[] {
  return labels.map((label, i) => ({ label, state: i < active ? 'done' : i === active ? 'active' : 'pending' }))
}

/**
 * Resolve once the overlay has had a chance to mount and paint. Call it
 * before CPU-heavy work (key derivation, password hashing) that blocks the JS
 * thread — the pulse itself runs on the UI thread and keeps animating, but the
 * modal has to be on screen first.
 */
export function afterOverlayPaints(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))))
}

/**
 * Full-screen, blocking progress state for anything that signs or submits —
 * the user sees one clear "this is happening" screen instead of a spinner
 * appended under a form they can still poke at.
 */
export function ProcessingOverlay({ visible, variant = 'verify', title, subtitle, steps, footnote = 'Keep the app open — this takes a few seconds on Stellar.', onCancel }: ProcessingOverlayProps) {
  return (
    <Modal visible={visible} animationType="fade" statusBarTranslucent onRequestClose={() => { onCancel?.() /* otherwise not dismissible */ }}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: Colors.surfaceBg }]} />
      <SafeAreaView style={styles.container}>
        <View style={styles.stage} accessibilityLiveRegion="polite">
          {variant === 'nfc' ? <NfcScanPulse size={200} /> : <VerifyingPulse size={200} />}
          <Text style={styles.title}>{title}</Text>
          {!!subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
        </View>

        {steps && steps.length > 0 && (
          <View style={styles.steps} accessibilityRole="list">
            {steps.map((s) => (
              <View key={s.label} style={styles.stepRow} accessible accessibilityLabel={`${s.label}, ${s.state === 'done' ? 'done' : s.state === 'active' ? 'in progress' : 'waiting'}`}>
                <View style={styles.stepDot}>
                  {s.state === 'done' && <Ionicons name="checkmark" size={16} color={Colors.gold} />}
                  {s.state === 'active' && <VerifyingPulse size={14} />}
                </View>
                <Text style={[styles.stepLabel, s.state === 'pending' && styles.stepLabelPending]}>{s.label}</Text>
              </View>
            ))}
          </View>
        )}

        <Text style={styles.footnote}>{footnote}</Text>
        {onCancel ? <Button label="Cancel" variant="gray" onPress={onCancel} fullWidth style={styles.cancel} accessibilityLabel="Cancel and stop waiting for the card" /> : null}
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'space-between', paddingHorizontal: Layout.gutter, paddingVertical: Spacing.lg },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm },
  title: { ...Type.title2, alignSelf: 'stretch', textAlign: 'center', marginTop: Spacing.lg },
  subtitle: { ...Type.body, color: Colors.labelSecondary, textAlign: 'center', alignSelf: 'stretch' },
  // Steps sit in one inset-grouped block, like an iOS progress checklist.
  steps: { gap: Spacing.md, paddingHorizontal: Layout.gutter, paddingVertical: Spacing.md, marginBottom: Spacing.md, backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepDot: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  stepLabel: { ...Type.body, flexShrink: 1 },
  stepLabelPending: { color: Colors.labelSecondary },
  footnote: { ...Type.footnote, alignSelf: 'stretch', textAlign: 'center' },
  cancel: { marginTop: Spacing.md },
})
