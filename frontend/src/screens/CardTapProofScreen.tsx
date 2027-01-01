import { useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, TextInput, ScrollView, KeyboardAvoidingView, Platform } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { Group, GroupValueRow } from '@/components/ui/List'
import { colorWithOpacity } from '@/constants/designTokens'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { ErrorState } from '@/components/ui/ErrorState'
import { TextAction } from '@/components/ui/List'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { popup } from '@/components/popup/Popup'
import { nfcService } from '@/services/nfc'
import { hashTagUid } from '@/lib/cardTap'
import { getCardSun, setCardSun, removeCardSun, sunConfigFromTap, type CardSunConfig } from '@/services/paymentRelay'
import { walletService } from '@/services/wallet'
import { x402 } from '@/domain/x402'
import { logger } from '@/lib/logger'

/**
 * NTAG 424 DNA tap proofs for one card. The owner enters the card's two SUN
 * keys and taps it once; the keys are checked against that tap and kept only
 * on this phone. From then on, a payment request for this card must carry a
 * fresh proof from the real card.
 */
export function CardTapProofScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const device = useAppStore((s) => s.devices.find((d) => d.id === id) ?? null)
  const [current, setCurrent] = useState<CardSunConfig | null | undefined>(undefined)
  const [metaKey, setMetaKey] = useState('')
  const [fileKey, setFileKey] = useState('')
  const [scanning, setScanning] = useState(false)
  const cancelled = useRef(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (device) getCardSun(device.deviceUidHash).then(setCurrent, () => setCurrent(null))
  }, [device])

  if (!device) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Tap proof" onBackPress={() => router.back()} />
        <ErrorState icon="search-outline" tone="neutral" title="Card not found" message="This card is no longer linked to this phone." primary={{ label: 'Back', onPress: () => router.back() }} />
      </SafeAreaView>
    )
  }

  /**
   * Tells device_registry whether this card proves its taps, so the payment
   * relay refuses proof-less requests for it before they reach this phone.
   * Best effort: this phone checks every proof itself either way.
   */
  const recordOnChain = async (sun: boolean) => {
    try {
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) return
      await x402.setTagProfileOnChain({ walletSecret: keys.stellarSecret, deviceHashHex: device.deviceUidHash, tagModel: 'NTAG424_DNA', sun })
    } catch (e: any) {
      logger.warn(`[tap-proof] couldn’t record the card profile on-chain: ${e?.message ?? e}`)
    }
  }

  const cancelScan = () => { cancelled.current = true; void nfcService.cancelRead(); setScanning(false) }

  const save = async () => {
    setError(null)
    cancelled.current = false
    setScanning(true)
    try {
      const tag = await nfcService.readTag(15_000)
      if (cancelled.current) return
      if (!tag) throw new Error(await nfcService.noCardMessage())
      if (hashTagUid(tag.uid) !== device.deviceUidHash) throw new Error(`That isn’t ${device.label}. Tap the card this screen is for.`)
      const cfg = sunConfigFromTap({ metaReadKey: metaKey, fileReadKey: fileKey }, tag.ndefUrl)
      await setCardSun(device.deviceUidHash, cfg)
      setCurrent(cfg)
      setMetaKey(''); setFileKey('')
      void recordOnChain(true)
    } catch (e: any) {
      setError(e?.message ?? 'Couldn’t read the card. Hold it flat on the back of the phone and try again.')
    } finally {
      setScanning(false)
    }
  }

  const remove = async () => {
    const ok = await popup.confirm({
      title: 'Stop checking tap proofs?',
      message: `Payment requests for ${device.label} will no longer need a proof from the real card. Its keys are deleted from this phone.`,
      icon: 'shield-outline',
      tone: 'danger',
      confirmLabel: 'Stop checking',
    })
    if (!ok) return
    await removeCardSun(device.deviceUidHash)
    setCurrent(null)
    void recordOnChain(false)
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Tap proof" onBackPress={() => router.back()} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView style={styles.flex} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <Ionicons name="shield-checkmark-outline" size={48} color={Colors.gold} style={styles.icon} />
          <Text style={styles.title} accessibilityRole="header">NTAG 424 DNA tap proof</Text>
          <Text style={styles.lead}>
            An NTAG 424 card signs every tap. With its keys on this phone, a copied card or a recorded tap can’t ask you for a payment. The keys never leave this phone.
          </Text>

          {current ? (
            <>
              <Group style={styles.group}>
                <GroupValueRow label="Status" value="Checking every tap" valueStyle={{ color: Colors.success }} />
                <GroupValueRow label="Card UID" value={current.uid.toUpperCase()} mono />
                <GroupValueRow label="Last tap counter" value={String(current.lastCounter)} last />
              </Group>
              <View style={styles.actions}>
                <TextAction label="Stop checking tap proofs" color={Colors.danger} onPress={remove} />
              </View>
            </>
          ) : current === null ? (
            <>
              <KeyField label="SDM Meta Read key" value={metaKey} onChange={setMetaKey} />
              <KeyField label="SDM File Read key" value={fileKey} onChange={setFileKey} />
              <Text style={styles.note}>
                Set the card up for SUN in NXP TagXplorer or TagWriter first, then enter its keys here. Noir checks them against one tap before saving.
              </Text>
            </>
          ) : null}
        </ScrollView>
        {current === null && (
          <View style={styles.footer}>
            {error ? <ErrorMessage message={error} variant="inline" /> : null}
            <Button
              label="Tap card to check and save"
              icon="radio"
              onPress={save}
              disabled={scanning || metaKey.length < 32 || fileKey.length < 32}
              fullWidth
            />
          </View>
        )}
      </KeyboardAvoidingView>
      <ProcessingOverlay visible={scanning} variant="nfc" title={`Hold ${device.label} to your phone`} subtitle="Checking its tap proof" onCancel={cancelScan} />
    </SafeAreaView>
  )
}

function KeyField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={[styles.field, value.length > 0 && styles.fieldActive]}>
        <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
          style={styles.input}
          value={value}
          onChangeText={(v) => onChange(v.replace(/[^0-9a-fA-F]/g, '').slice(0, 32))}
          placeholder="32 hex characters"
          placeholderTextColor={Colors.labelTertiary}
          autoCapitalize="characters"
          autoCorrect={false}
          secureTextEntry
          accessibilityLabel={label}
        />
        <Text style={styles.counter} maxFontSizeMultiplier={1.3}>{value.length}/32</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  body: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.lg },
  icon: { alignSelf: 'center', marginBottom: Spacing.sm },
  title: { ...Type.title2, textAlign: 'center' },
  lead: { ...Type.subhead, textAlign: 'center', marginTop: Spacing.sm, marginBottom: Spacing.lg },
  group: { marginTop: 0 },
  fieldWrap: { gap: Spacing.sm, marginBottom: Spacing.md },
  fieldLabel: { ...Type.footnote, paddingHorizontal: Layout.gutter },
  field: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, borderWidth: 1, borderColor: 'transparent',
    paddingHorizontal: Spacing.md, minHeight: 54,
  },
  fieldActive: { borderColor: colorWithOpacity(Colors.gold, 0.6) },
  input: { flex: 1, color: Colors.white, fontSize: Type.body.fontSize, paddingVertical: Spacing.md, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  counter: { ...Type.footnote, ...Type.num },
  note: { ...Type.footnote, paddingHorizontal: Layout.gutter },
  actions: { marginTop: Spacing.lg },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
