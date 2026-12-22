/**
 * Export Keys
 *
 * Reveals and copies the wallet's secrets: the 12-word recovery phrase, the
 * main Stellar secret key, and each per-card x402 agent secret.
 *
 * Security posture:
 * - Nothing is revealed until the user re-authenticates (biometrics, or PIN
 *   when biometrics are unavailable/not enrolled).
 * - Secrets are held in component state only while the screen is mounted and
 *   are wiped on unmount / when the screen is re-locked.
 * - Values are masked by default; revealing is per-item and explicit.
 * - Secrets are never logged, never sent over the network, and never written
 *   to a file. Copy-to-clipboard is the only egress, at the user's request.
 */
import { usePreventScreenCapture } from 'expo-screen-capture'
import { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, Platform, TextInput, KeyboardAvoidingView } from 'react-native'
import { popup } from '@/components/popup/Popup'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import * as Clipboard from 'expo-clipboard'
import { PressableScale } from '@/components/brand/PressableScale'
import { Toast } from '@/components/Toast'
import { walletService } from '@/services/wallet'
import { x402 } from '@/domain/x402'
import { authenticateWithDevice } from '@/services/biometrics'
import { verifyPassword } from '@/services/appPassword'
import { getUnlockOptions } from '@/services/appLock'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, Fonts, Layout, Type } from '@/constants/theme'
import type { ToastType } from '@/types'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ListSection, ListRow, TextAction } from '@/components/ui/List'
import { Button } from '@/components/Button'
import { VerifyingPulse } from '@/components/brand/VerifyingPulse'
import { afterOverlayPaints } from '@/components/flow/ProcessingOverlay'
import { EmptyState } from '@/components/EmptyState'

interface SecretItem {
  id: string
  label: string
  description: string
  value: string
  /** Recovery phrases render as wrapped words; keys render as a mono blob. */
  kind: 'phrase' | 'key'
}

export function ExportKeysScreen() {
  // Shows the recovery phrase and secret keys: no screenshots, recordings or app-switcher preview.
  usePreventScreenCapture('export-keys')
  const router = useRouter()

  const [unlocked, setUnlocked] = useState(false)
  const [checking, setChecking] = useState(false)
  // The wallet password is the default gate; phone unlock goes first only
  // when it is turned on in Security settings and the phone has a lock.
  const deviceUnlockEnabled = useAppStore((st) => st.security.deviceUnlockEnabled)
  const [needsPassword, setNeedsPassword] = useState(true)
  const [deviceAvailable, setDeviceAvailable] = useState(false)
  // A fingerprint is drawn only when the phone will ask for one.
  const [deviceIcon, setDeviceIcon] = useState<'finger-print-outline' | 'phone-portrait-outline'>('phone-portrait-outline')
  useEffect(() => {
    let cancelled = false
    getUnlockOptions(deviceUnlockEnabled).then((o) => {
      if (cancelled) return
      setDeviceAvailable(o.device)
      setDeviceIcon(o.deviceBiometric ? 'finger-print-outline' : 'phone-portrait-outline')
      setNeedsPassword(!o.device)
    })
    return () => { cancelled = true }
  }, [deviceUnlockEnabled])
  const [pw, setPw] = useState('')
  const [pwError, setPwError] = useState('')
  const [items, setItems] = useState<SecretItem[]>([])
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [toast, setToast] = useState<{ visible: boolean; type: ToastType; title: string; message?: string }>({
    visible: false, type: 'info', title: '',
  })

  const showToast = (title: string, message?: string, type: ToastType = 'info') =>
    setToast({ visible: true, type, title, message })

  /** Wipe secrets from memory when leaving the screen. */
  useEffect(() => {
    return () => {
      setItems([])
      setRevealed({})
    }
  }, [])

  const loadSecrets = useCallback(async () => {
    const keys = await walletService.loadKeys()
    if (!keys) {
      showToast('No wallet found', 'There is no wallet stored on this phone.', 'error')
      return
    }

    const next: SecretItem[] = []
    if (keys.mnemonic) {
      next.push({
        id: 'mnemonic',
        label: 'Recovery phrase',
        description: 'Restores this wallet and the card agents made from it.',
        value: keys.mnemonic,
        kind: 'phrase',
      })
    }
    if (keys.stellarSecret) {
      next.push({
        id: 'stellarSecret',
        label: 'Main wallet secret key',
        description: keys.stellarPublic
          ? `For ${keys.stellarPublic.slice(0, 8)}…${keys.stellarPublic.slice(-6)}`
          : 'Signs payments from your main wallet.',
        value: keys.stellarSecret,
        kind: 'key',
      })
    }

    // Per-card agent secrets (multi-agent: one per linked NFC card).
    try {
      const agents = await x402.listAgents()
      for (const agent of agents) {
        const secret = await x402.getAgentSecret(agent.index)
        if (!secret) continue
        next.push({
          id: `agent-${agent.index}`,
          label: `${agent.label} (agent ${agent.index})`,
          description: `Card agent secret key for ${agent.publicKey.slice(0, 8)}…${agent.publicKey.slice(-6)}`,
          value: secret,
          kind: 'key',
        })
      }
    } catch {
      // Agent enumeration is non-critical; still show wallet secrets.
    }

    setItems(next)
    setUnlocked(true)
  }, [])

  const handleUnlock = useCallback(async () => {
    setChecking(true)
    try {
      // Same gate as the app lock: phone unlock when on, else the password.
      const result = await authenticateWithDevice('Authenticate to export your keys')
      if (!result.ok) {
        // Cancelled, or the phone lock went away: use the wallet password.
        if (result.reason === 'cancelled' || result.reason === 'no-device-lock') {
          setNeedsPassword(true)
          return
        }
        showToast('Not unlocked', result.message, 'error')
        return
      }
      await loadSecrets()
    } finally {
      setChecking(false)
    }
  }, [loadSecrets])

  const verifying = useRef(false)
  const handlePassword = useCallback(async () => {
    if (!pw || verifying.current) return
    verifying.current = true
    setChecking(true)
    setPwError('')
    try {
      // The hash blocks the JS thread for seconds: let "Checking…" paint first.
      await afterOverlayPaints()
      const result = await verifyPassword(pw)
      setPw('')
      if (!result.ok) {
        setPwError(result.retryAfterMs > 0
          ? `Too many attempts. Try again in ${Math.ceil(result.retryAfterMs / 1000)}s.`
          : 'Incorrect password')
        return
      }
      setNeedsPassword(false)
      await loadSecrets()
    } finally {
      verifying.current = false
      setChecking(false)
    }
  }, [pw, loadSecrets])

  const handleCopy = useCallback(async (item: SecretItem) => {
    await Clipboard.setStringAsync(item.value)
    showToast('Copied', `${item.label} is on the clipboard. Paste it somewhere safe, then clear the clipboard.`, 'success')
  }, [])

  const confirmReveal = useCallback((item: SecretItem) => {
    if (revealed[item.id]) {
      setRevealed((prev) => ({ ...prev, [item.id]: false }))
      return
    }
    const doReveal = () => setRevealed((prev) => ({ ...prev, [item.id]: true }))
    if (Platform.OS === 'web') { doReveal(); return }
    popup.confirm({
      title: `Reveal ${item.kind === 'phrase' ? 'recovery phrase' : 'secret key'}?`,
      message: 'Make sure nobody can see your screen. Anyone with this value can spend your funds.',
      icon: 'eye-outline',
      tone: 'danger',
      confirmLabel: 'Reveal',
    }).then((ok) => { if (ok) doReveal() })
  }, [revealed])

  const relock = useCallback(() => {
    setUnlocked(false)
    setItems([])
    setRevealed({})
  }, [])

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader
        title="Export keys"
        onBackPress={() => router.back()}
        rightAction={unlocked ? (
          <PressableScale style={styles.headerBtn} onPress={relock} accessibilityRole="button" accessibilityLabel="Hide keys">
            <Ionicons name="lock-closed-outline" size={22} color={Colors.goldText} />
          </PressableScale>
        ) : undefined}
      />

      {!unlocked && (
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView style={styles.flex} contentContainerStyle={styles.gate} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Ionicons name={needsPassword ? 'key-outline' : deviceIcon} size={48} color={Colors.gold} />
            <Text style={styles.gateTitle} accessibilityRole="header">{needsPassword ? 'Enter your password' : 'Confirm it’s you'}</Text>
            <Text style={styles.gateBody}>
              {needsPassword ? 'Use your wallet password to see your keys.' : 'Your recovery phrase and keys are shown after you unlock.'}
            </Text>
            {needsPassword && (
              <>
                <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
                  style={styles.pwInput}
                  value={pw}
                  onChangeText={(v) => { setPwError(''); setPw(v) }}
                  placeholder="Password"
                  placeholderTextColor={Colors.labelTertiary}
                  secureTextEntry
                  autoFocus
                  autoCapitalize="none"
                  autoCorrect={false}
                  onSubmitEditing={handlePassword}
                  accessibilityLabel="Password"
                />
                {checking && (
                  <View style={styles.checking} accessibilityLiveRegion="polite">
                    <VerifyingPulse size={18} color={Colors.gold} />
                    <Text style={styles.checkingText}>Checking your password…</Text>
                  </View>
                )}
                {!!pwError && <Text style={styles.pwError} accessibilityLiveRegion="polite">{pwError}</Text>}
              </>
            )}
            <View style={styles.warn}>
              <Ionicons name="warning-outline" size={18} color={Colors.warning} />
              <Text style={styles.warnText}>Anyone with these keys can take your funds. Never share them, type them into a website, or screenshot them.</Text>
            </View>
          </ScrollView>
          <View style={styles.footer}>
            <Button
              label={checking ? 'Checking…' : 'Unlock'}
              icon={needsPassword ? 'lock-open-outline' : deviceIcon}
              onPress={needsPassword ? handlePassword : handleUnlock}
              disabled={checking || (needsPassword && !pw)}
              fullWidth
            />
            {deviceAvailable && (
              <TextAction
                label={needsPassword ? 'Use phone unlock instead' : 'Use password instead'}
                onPress={() => { setPwError(''); setPw(''); setNeedsPassword((v) => !v) }}
                disabled={checking}
              />
            )}
          </View>
        </KeyboardAvoidingView>
      )}

      {unlocked && (
        <ScrollView style={styles.flex} contentContainerStyle={styles.keys}>
          {items.length === 0 && <EmptyState icon="key-outline" title="No keys here" description="This phone holds no keys that can be exported." />}
          {items.map((item, i) => {
            const isRevealed = !!revealed[item.id]
            return (
              <ListSection key={item.id} header={item.label} footer={item.description} first={i === 0}>
                <PressableScale
                  style={styles.secret}
                  onPress={isRevealed ? () => handleCopy(item) : () => confirmReveal(item)}
                  accessibilityRole="button"
                  accessibilityLabel={isRevealed ? `Copy ${item.label}` : `Reveal ${item.label}`}
                >
                  {item.kind === 'phrase' ? (
                    <View style={styles.phraseGrid}>
                      {item.value.trim().split(/\s+/).map((word, n) => (
                        <View key={n} style={styles.phraseCell}>
                          <Text style={styles.phraseIndex}>{n + 1}</Text>
                          <Text style={[styles.phraseWord, !isRevealed && styles.masked]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{isRevealed ? word : '••••'}</Text>
                        </View>
                      ))}
                    </View>
                  ) : (
                    splitKey(item.value).map((line, n) => (
                      <Text key={n} style={[styles.keyLine, !isRevealed && styles.masked]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
                        {isRevealed ? line : '•'.repeat(line.length)}
                      </Text>
                    ))
                  )}
                  <View style={styles.secretLine} />
                </PressableScale>
                <ListRow title={isRevealed ? 'Hide' : 'Reveal'} titleColor={Colors.goldText} onPress={() => confirmReveal(item)} accessibilityLabel={`${isRevealed ? 'Hide' : 'Reveal'} ${item.label}`} />
                <ListRow title="Copy" titleColor={Colors.goldText} onPress={() => handleCopy(item)} accessibilityLabel={`Copy ${item.label}`} />
              </ListSection>
            )
          })}
        </ScrollView>
      )}

      <Toast visible={toast.visible} type={toast.type} title={toast.title} message={toast.message} onDismiss={() => setToast((prev) => ({ ...prev, visible: false }))} />
    </SafeAreaView>
  )
}

/** Masked placeholder so the layout doesn't jump when revealing. */
function splitKey(value: string): string[] {
  const half = Math.ceil(value.length / 2)
  return [value.slice(0, half), value.slice(half)].filter(Boolean)
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  headerBtn: { width: Layout.navBarHeight, height: Layout.navBarHeight, alignItems: 'center', justifyContent: 'center' },
  gate: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, paddingHorizontal: Layout.gutter, paddingVertical: Spacing.md },
  gateTitle: { ...Type.title2, marginTop: Spacing.sm, textAlign: 'center' },
  gateBody: { ...Type.body, color: Colors.labelSecondary, textAlign: 'center', maxWidth: 320 },
  pwInput: { alignSelf: 'stretch', minHeight: 54, paddingHorizontal: Spacing.md, borderRadius: Layout.groupRadius, backgroundColor: Colors.groupedBg, color: Colors.white, fontSize: Type.body.fontSize, marginTop: Spacing.md },
  pwError: { ...Type.footnote, color: Colors.danger, textAlign: 'center' },
  checking: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  checkingText: { ...Type.footnote, color: Colors.goldText },
  warn: { flexDirection: 'row', gap: Spacing.sm, alignSelf: 'stretch', marginTop: Spacing.md, paddingHorizontal: Layout.gutter },
  warnText: { ...Type.footnote, flex: 1 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md, gap: Spacing.xs },
  keys: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.xl },
  secret: { padding: Spacing.md, minHeight: 76, justifyContent: 'center' },
  secretLine: { position: 'absolute', left: Layout.gutter, right: 0, bottom: 0, height: Layout.hairline, backgroundColor: Colors.separator },
  phraseGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: Spacing.md },
  // Two columns so 8-letter words never wrap or clip.
  phraseCell: { width: '50%', flexDirection: 'row', alignItems: 'baseline', gap: Spacing.sm, paddingRight: Spacing.sm },
  phraseIndex: { ...Type.footnote, ...Type.num, minWidth: 20, textAlign: 'right' },
  phraseWord: { ...Type.headline, flex: 1 },
  keyLine: { fontFamily: Fonts.mono, fontSize: Type.subhead.fontSize, lineHeight: 24, color: Colors.white, textAlign: 'center' },
  masked: { color: Colors.labelSecondary, letterSpacing: 1 },
})
