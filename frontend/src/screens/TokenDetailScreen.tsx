import { useEffect, useState } from 'react'
import { TokenIcon } from '@/components/TokenIcon'
import { View, Text, StyleSheet, ScrollView, Linking, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, Fonts, FontScaleCap, Layout, Type } from '@/constants/theme'
import { GroupedRow, GroupedSection } from '@/components/ui/List'
import { formatFullAmount } from '@/components/ui/format'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ErrorState } from '@/components/ui/ErrorState'
import { TextAction } from '@/components/ui/List'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { popup } from '@/components/popup/Popup'
import { parseAssetId, knownAsset, canRemoveTrustline, issuerLabel, type AssetRef } from '@/domain/assets'
import { stellarService } from '@/services/stellar-service'
import { removeToken, TRUSTLINE_RESERVE_XLM } from '@/lib/tokens'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { fitAmountSize, shortAddr } from '@/screens/SendScreen'

export function TokenDetailScreen() {
  const router = useRouter()
  const { id } = useLocalSearchParams<{ id: string }>()
  const { balance, network } = useAppStore()
  const { width, fontScale } = useWindowDimensions()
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
  const balanceText = formatFullAmount(token.balance)
  const amountSize = fitAmountSize(balanceText, Type.display.fontSize, (width - 2 * Layout.gutter - token.code.length * 13 - 6) * 0.92, fontScale)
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
          <TokenIcon asset={{ code: token.code, issuer: token.issuer }} size={56} />
          <View style={styles.amountRow} accessible accessibilityLabel={`${balanceText} ${token.code}`}>
            <Text style={[styles.amount, { fontSize: amountSize, lineHeight: Math.round(amountSize * 1.2) }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={FontScaleCap.display}>
              {balanceText}
            </Text>
            <Text style={styles.code} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.display}>{token.code}</Text>
          </View>
          {token.authorized === false && <Text style={styles.warn}>The issuer hasn’t approved this wallet yet, so it can’t receive {token.code}.</Text>}
        </View>

        <View style={styles.actions}>
          <View style={styles.action}><Button label="Send" icon="arrow-up" onPress={() => router.push({ pathname: '/send', params: { asset: `${token.code}:${token.issuer}` } })} disabled={Number(token.balance) <= 0} fullWidth /></View>
          <View style={styles.action}><Button label="Receive" icon="arrow-down" variant="secondary" onPress={() => router.push({ pathname: '/receive', params: { asset: `${token.code}:${token.issuer}` } })} fullWidth /></View>
        </View>

        <GroupedSection header="About">
          <GroupedRow label="Issuer" value={domain === undefined ? 'Checking…' : issuerLabel(token.issuer, domain)} />
          <GroupedRow label="Issuer address" value={shortAddr(token.issuer)} copy={token.issuer} mono />
          <GroupedRow label="Reserve" value={`${TRUSTLINE_RESERVE_XLM} XLM while held`} />
        </GroupedSection>
        {network === 'testnet' && known?.faucet && (
          <TextAction label={`Get testnet ${token.code}`} icon="water-outline" onPress={() => Linking.openURL(known.faucet!)} />
        )}

        {error ? <ErrorMessage message={error} variant="inline" /> : null}
        <View style={styles.remove}>
          <TextAction
            label="Remove token"
            color={removable ? Colors.danger : Colors.labelSecondary}
            disabled={!removable || busy}
            onPress={remove}
          />
          {!removable && <Text style={styles.removeHint}>Send or swap all your {token.code} to remove it.</Text>}
        </View>
      </ScrollView>
      <ProcessingOverlay visible={busy} title="Removing token" subtitle="Closing the trustline on Stellar" />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  body: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.xl },
  hero: { alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.lg },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: 6, maxWidth: '100%' },
  amount: { ...Type.display, flexShrink: 1 },
  code: { ...Type.title3, fontFamily: Fonts.displayRg, flexShrink: 0, color: Colors.labelSecondary },
  warn: { ...Type.footnote, color: Colors.warning, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: Spacing.sm },
  action: { flex: 1 },
  remove: { marginTop: Spacing.lg, alignItems: 'center' },
  removeHint: { ...Type.footnote, color: Colors.labelSecondary, textAlign: 'center' },
})
