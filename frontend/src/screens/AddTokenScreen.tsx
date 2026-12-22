import { useState } from 'react'
import { TokenIcon } from '@/components/TokenIcon'
import { View, Text, StyleSheet, TextInput, ScrollView, KeyboardAvoidingView, Platform } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, FontSize, FontWeight } from '@/constants/theme'
import { colorWithOpacity } from '@/constants/designTokens'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { SectionLabel, ListRow } from '@/components/ui/List'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { popup } from '@/components/popup/Popup'
import { KNOWN_ASSETS, validateAsset, issuerLabel, type AssetRef } from '@/domain/assets'
import { stellarService } from '@/services/stellar-service'
import { addToken, TRUSTLINE_RESERVE_XLM } from '@/lib/tokens'
import { humanizeStellarError } from '@/lib/stellarErrors'

/**
 * Add a token: a known one (issuer checked on Horizon) or any code + issuer.
 * Before signing, the sheet shows the issuer's on-chain home domain, so a
 * look-alike "USDC" from an unknown issuer is easy to spot.
 */
export function AddTokenScreen() {
  const router = useRouter()
  const { balance, network } = useAppStore()
  const [code, setCode] = useState('')
  const [issuer, setIssuer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const held = (a: AssetRef) => !!balance.tokens?.some((t) => t.code === a.code && t.issuer === a.issuer)

  const add = async (a: AssetRef, knownDomain?: string) => {
    setError(null)
    let ref: AssetRef
    try { ref = validateAsset(a.code, a.issuer) } catch (e: any) { setError(e.message); return }
    setBusy(true)
    const domain = await stellarService.issuerHomeDomain(ref.issuer)
    setBusy(false)
    const mismatch = knownDomain && domain !== knownDomain
    const ok = await popup.sign({
      title: `Add ${ref.code}?`,
      message: domain
        ? `Issued by ${domain}${mismatch ? ` (expected ${knownDomain})` : ''}. Only add tokens from issuers you trust.`
        : 'This issuer publishes no home domain, so there’s nothing to verify it against. Only add it if you know who issues it.',
      icon: 'add-circle-outline',
      tone: domain && !mismatch ? undefined : 'danger',
      details: [
        { label: 'Token', value: ref.code },
        { label: 'Issuer', value: issuerLabel(ref.issuer, domain) },
        { label: 'Address', value: `${ref.issuer.slice(0, 6)}…${ref.issuer.slice(-6)}`, mono: true },
        { label: 'Reserve', value: `${TRUSTLINE_RESERVE_XLM} XLM set aside while you hold it`, emphasis: true },
      ],
      confirmLabel: 'Add token',
    })
    if (!ok) return
    setBusy(true)
    try {
      await addToken(ref)
      router.back()
    } catch (e: any) {
      setError(humanizeStellarError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Add token" onBackPress={() => router.back()} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <SectionLabel title="Popular" />
          {KNOWN_ASSETS[network].map((k, i, all) => (
            <ListRow
              key={k.code + k.issuer}
              iconNode={<TokenIcon asset={{ code: k.code, issuer: k.issuer }} size={30} />}
              title={`${k.name}`}
              subtitle={`${k.code} · ${k.domain}`}
              value={held(k) ? 'Added' : undefined}
              chevron={!held(k)}
              disabled={held(k) || busy}
              onPress={() => add(k, k.domain)}
              last={i === all.length - 1}
            />
          ))}

          <SectionLabel title="Any Stellar token" />
          <View style={styles.field}>
            <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
              style={styles.input} value={code} onChangeText={(v) => setCode(v.replace(/[^A-Za-z0-9]/g, '').slice(0, 12).toUpperCase())}
              placeholder="Code (e.g. USDC)" placeholderTextColor={Colors.mutedWhite} autoCapitalize="characters" autoCorrect={false}
              accessibilityLabel="Token code"
            />
          </View>
          <View style={styles.field}>
            <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
              style={[styles.input, styles.mono]} value={issuer} onChangeText={(v) => setIssuer(v.trim().toUpperCase())}
              placeholder="Issuer address (G…)" placeholderTextColor={Colors.mutedWhite} autoCapitalize="characters" autoCorrect={false}
              accessibilityLabel="Issuer address"
            />
          </View>
          {error ? <ErrorMessage message={error} variant="inline" /> : null}
          <Text style={styles.note}>
            A token needs a trustline, which sets aside {TRUSTLINE_RESERVE_XLM} XLM. You get it back when you remove the token. You have {Math.max(0, balance.xlm).toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM.
          </Text>
          <Button label="Add token" onPress={() => add({ code, issuer })} disabled={busy || !code || issuer.length !== 56} fullWidth />
        </ScrollView>
      </KeyboardAvoidingView>
      <ProcessingOverlay visible={busy} title="Adding token" subtitle="Signing the trustline on Stellar" />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  body: { paddingHorizontal: 20, paddingBottom: Spacing.xl, gap: Spacing.sm },
  field: {
    backgroundColor: Colors.midGrey, borderRadius: 14, borderWidth: 1, borderColor: colorWithOpacity(Colors.gold, 0),
    paddingHorizontal: Spacing.md, minHeight: 52, justifyContent: 'center',
  },
  input: { color: Colors.white, fontSize: FontSize.md, paddingVertical: Spacing.sm },
  mono: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: FontSize.sm },
  note: { fontSize: FontSize.xs, color: Colors.mutedWhite, lineHeight: 18, marginVertical: Spacing.xs, fontWeight: FontWeight.regular },
})
