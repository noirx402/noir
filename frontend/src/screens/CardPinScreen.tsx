import { useEffect, useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter, useLocalSearchParams } from 'expo-router'
import * as Haptics from 'expo-haptics'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { ErrorState } from '@/components/ui/ErrorState'
import { NumericKeypad } from '@/components/NumericKeypad'
import { useBackTo } from '@/hooks/useBackTo'
import { cardPin } from '@/services/paymentRelay'
import { PIN_MAX, PIN_MIN, PIN_TRIES, type PinStatus } from '@/lib/cardPin'

/**
 * Sets a card's PIN on its owner's phone. Whoever taps the card types it on
 * the phone they tap, like a debit card at a shop; this phone checks it and
 * pays. A new PIN also unlocks a card locked by wrong PINs.
 */
export function CardPinScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const device = useAppStore((s) => s.devices.find((d) => d.id === id))
  const [status, setStatus] = useState<PinStatus | null>(null)
  const [step, setStep] = useState<'new' | 'repeat'>('new')
  const [first, setFirst] = useState('')
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (device) cardPin.status(device.deviceUidHash).then(setStatus, () => setStatus(null))
  }, [device])

  const startOver = () => { setStep('new'); setFirst(''); setPin('') }
  useBackTo(step === 'repeat', startOver)

  if (!device) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Card PIN" onBackPress={() => router.back()} />
        <ErrorState icon="search-outline" tone="neutral" title="Card not found" message="This card is no longer linked to this phone." primary={{ label: 'Back', onPress: () => router.back() }} />
      </SafeAreaView>
    )
  }

  const next = async () => {
    setError(null)
    if (step === 'new') {
      setFirst(pin)
      setPin('')
      setStep('repeat')
      return
    }
    if (pin !== first) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {})
      setError('The PINs don’t match. Enter the new PIN again.')
      startOver()
      return
    }
    setSaving(true)
    try {
      await cardPin.set(device.deviceUidHash, pin)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      router.back()
    } catch (e: any) {
      setError(e?.message ?? 'The PIN couldn’t be saved.')
      startOver()
    } finally {
      setSaving(false)
    }
  }

  const title = step === 'new' ? (status?.set ? 'Enter a new PIN' : 'Choose a PIN') : 'Enter it again'
  const hint = status?.locked
    ? `${device.label} is locked after ${PIN_TRIES} wrong PINs. A new PIN unlocks it.`
    : `${PIN_MIN} to ${PIN_MAX} digits. Whoever taps ${device.label} types it on the phone they tap, and this phone checks it. ${PIN_TRIES} wrong PINs lock the card.`

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Card PIN" onBackPress={step === 'repeat' ? startOver : () => router.back()} />
      <View style={styles.body}>
        <Text style={styles.title} accessibilityRole="header">{title}</Text>
        <Text style={styles.hint}>{hint}</Text>
        <View style={styles.dots} accessible accessibilityLabel={`${pin.length} of ${PIN_MAX} digits entered`} accessibilityLiveRegion="polite">
          {Array.from({ length: PIN_MAX }, (_, i) => (
            <View key={i} style={[styles.dot, i < pin.length && styles.dotFilled, i >= PIN_MIN && i >= pin.length && styles.dotOptional]} />
          ))}
        </View>
        {error ? <ErrorMessage message={error} variant="inline" /> : null}
      </View>
      <NumericKeypad value={pin} onChangeValue={(v) => setPin(v.replace(/\D/g, '').slice(0, PIN_MAX))} maxDigits={PIN_MAX} disabled={saving} />
      <View style={styles.footer}>
        <Button
          label={saving ? 'Saving…' : step === 'new' ? 'Next' : 'Save PIN'}
          onPress={next}
          disabled={saving || pin.length < PIN_MIN}
          fullWidth
        />
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md, paddingHorizontal: Layout.gutter },
  title: { ...Type.title2, textAlign: 'center' },
  hint: { ...Type.subhead, textAlign: 'center', maxWidth: 320 },
  dots: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.sm },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: Colors.gold },
  dotFilled: { backgroundColor: Colors.gold },
  dotOptional: { opacity: 0.4 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
