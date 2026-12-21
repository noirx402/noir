import { useEffect, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, Linking } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, FontSize, Fonts } from '@/constants/theme'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ErrorState } from '@/components/ui/ErrorState'
import { KeyValueRow, TextAction, SectionLabel } from '@/components/ui/List'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { popup } from '@/components/popup/Popup'
import { parseAssetId, knownAsset, canRemoveTrustline, issuerLabel, type AssetRef } from '@/domain/assets'
import { stellarService } from '@/services/stellar-service'
import { removeToken, TRUSTLINE_RESERVE_XLM } from '@/lib/tokens'
import { humanizeStellarError } from '@/lib/stellarErrors'

export function TokenDetailScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const { balance, network } = useAppStore()
  const [domain, setDomain] = useState<string | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  let ref: AssetRef | null = null
  try { const p = parseAssetId(String(id ?? '')); ref = p === 'native' ? null : p } catch { ref = null }
  const token = ref ? balance.tokens?.find((t) => t.code === ref!.code && t.issuer === ref!.issuer) : undefined
  const known = ref ? knownAsset(network, ref) : undefined

  useEffect(() => {
    if (ref) stellarService.issuerHomeDomain(ref.issuer).then(setDomain, () => setDomain(null))
  }, [ref?.code, ref?.issuer])

  if (!ref || !token) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Token" onBackPress={() => router.back()} />
        <ErrorState icon="search-outline" tone="neutral" title="Token not in this wallet" message="It may have been removed." primary={{ label: 'Back', onPress: () => router.back() }} />
      </SafeAreaView>
    )
  }

  const removable = canRemoveTrustline(token)
  const remove = async () => {
    const ok = await popup.sign({
      title: `Remove ${token.code}?`,
      message: `Closes the trustline. You get back the ${TRUSTLINE_RESERVE_XLM} XLM it set aside, and can add it again any time.`,
      icon: 'remove-circle-outline',
      tone: 'danger',
      confirmLabel: 'Remove token',
    })
    if (!ok) return
    setBusy(true); setError(null)
    try {
      await removeToken(ref!)
      router.back()
    } catch (e: any) {
      setError(humanizeStellarError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title={known?.name ?? token.code} onBackPress={() => router.back()} />
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.hero}>
          <View style={styles.amountRow}>
            <Text style={styles.amount} numberOfLines={1} adjustsFontSizeToFit>
              {Number(token.balance).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 7 })}
            </Text>
            <Text style={styles.code}>{token.code}</Text>
          </View>
          {token.authorized === false && <Text style={styles.warn}>The issuer hasn’t approved this wallet yet, so it can’t receive {token.code}.</Text>}
        </View>

        <View style={styles.actions}>
          <Button label="Send" icon="arrow-up" onPress={() => router.push({ pathname: '/send', params: { asset: `${token.code}:${token.issuer}` } })} disabled={Number(token.balance) <= 0} style={{ flex: 1 }} />
          <Button label="Receive" icon="arrow-down" variant="secondary" onPress={() => router.push({ pathname: '/receive', params: { asset: `${token.code}:${token.issuer}` } })} style={{ flex: 1 }} />
        </View>

        <SectionLabel title="About" />
        <KeyValueRow label="Issuer" value={domain === undefined ? 'Checking…' : issuerLabel(token.issuer, domain)} />
        <KeyValueRow label="Issuer address" value={`${token.issuer.slice(0, 6)}…${token.issuer.slice(-6)}`} mono />
        <KeyValueRow label="Reserve" value={`${TRUSTLINE_RESERVE_XLM} XLM while held`} last />
        {network === 'testnet' && known?.faucet && (
          <TextAction label={`Get testnet ${token.code}`} icon="water-outline" onPress={() => Linking.openURL(known.faucet!)} />
        )}

        {error ? <ErrorMessage message={error} variant="inline" /> : null}
        <View style={styles.remove}>
          <TextAction
            label={removable ? 'Remove token' : `Send or swap all your ${token.code} to remove it`}
            color={removable ? Colors.danger : Colors.mutedWhite}
            disabled={!removable || busy}
            onPress={remove}
          />
        </View>
      </ScrollView>
      <ProcessingOverlay visible={busy} title="Removing token" subtitle="Closing the trustline on Stellar" />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  body: { paddingHorizontal: 20, paddingBottom: Spacing.xl },
  hero: { alignItems: 'center', gap: 6, paddingVertical: Spacing.lg },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  amount: { fontFamily: Fonts.display, fontSize: 40, color: Colors.white, fontVariant: ['tabular-nums'] },
  code: { fontFamily: Fonts.displayMd, fontSize: FontSize.lg - 2, color: Colors.mutedWhite },
  warn: { fontSize: FontSize.sm, color: Colors.warning, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.md },
  remove: { marginTop: Spacing.xl },
})
