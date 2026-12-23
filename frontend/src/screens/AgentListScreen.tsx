import { useCallback, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, RefreshControl } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useRouter } from 'expo-router'
import { TapGlyph } from '@/components/brand/BrandGlyph'
import { useAppStore } from '@/store/useAppStore'
import { x402 } from '@/domain/x402'
import type { Device } from '@/types'
import { formatAmount, shortAddress } from '@/lib/txFormat'
import { cardTotalCents, cardTotalsByUnit, formatCardTotals, loadCardBalances, type CardBalance } from '@/lib/cardBalances'
import { Colors, FontScaleCap, Layout, Spacing, Type } from '@/constants/theme'
import { Group, GroupRow, PageTitle } from '@/components/ui/List'
import { CardFace } from '@/components/ui/CardFace'
import { Button } from '@/components/Button'

interface AgentRow extends CardBalance {
  device: Device
  agentPub?: string
}

/** A card before its balances are read. */
const blankRow = (d: Device): AgentRow => ({ device: d, agentPub: d.agentPublicKey, agentCents: null, tapCents: null, unit: null })

/** Agents tab: one row per linked card's payment agent. */
export function AgentListScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { devices, user } = useAppStore()
  // Seeded from the store so a wallet with cards never flashes "No cards yet".
  const [rows, setRows] = useState<AgentRow[]>(() => devices.filter((d) => !!d.agentPublicKey).map(blankRow))
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    const linked = devices.filter((d) => !!d.agentPublicKey)
    // Show the cards immediately; balances fill in when the reads return.
    setRows((prev) => linked.map((d) => prev.find((r) => r.device.id === d.id) ?? blankRow(d)))
    try {
      // Self-heal local agent metadata from the persisted device list.
      await x402.syncAgentsFromDevices(linked.map((d) => ({
        deviceUidHash: d.deviceUidHash, agentPublicKey: d.agentPublicKey, label: d.label, createdAt: d.createdAt,
      })))
    } catch { /* non-critical */ }

    const balances = await loadCardBalances(linked, user?.stellarPublicKey)
    const next = linked.map((d): AgentRow => ({ device: d, agentPub: d.agentPublicKey, ...balances[d.id] }))
    setRows(next)
    setLoading(false)
  }, [devices, user?.stellarPublicKey])

  useFocusEffect(useCallback(() => { load() }, [load]))

  const onRefresh = async () => {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }

  const totals = cardTotalsByUnit(rows)
  const [mainTotal, ...otherTotals] = totals
  const linkDevice = () => router.push('/link-device')

  const statusLabel = (st: string) => st.charAt(0).toUpperCase() + st.slice(1)
  const statusColor = (st: string) => (st === 'active' ? Colors.success : st === 'frozen' ? Colors.warning : Colors.mutedWhite)

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView
        style={styles.flex}
        contentContainerStyle={[styles.content, rows.length === 0 && styles.contentEmpty, { paddingBottom: Math.max(insets.bottom + 16, 24) }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.gold} colors={[Colors.gold]} />}
      >
        <View style={styles.titleWrap}><PageTitle title="Agents" subtitle={rows.length ? 'Each card pays through its own agent.' : undefined} /></View>
        {rows.length === 0 ? (
          <EmptyAgents />
        ) : (
          <>
            {/* Summary: what's on all cards, amount and unit on one baseline. */}
            <View style={styles.summary} accessible accessibilityLabel={`${formatCardTotals(totals)} on ${rows.length} ${rows.length === 1 ? 'card' : 'cards'}`}>
              <Text style={Type.footnote}>On your cards</Text>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={FontScaleCap.display}>{mainTotal ? formatAmount(mainTotal.cents) : loading ? '…' : '—'}</Text>
                <Text style={styles.summaryUnit} maxFontSizeMultiplier={FontScaleCap.display}>{mainTotal?.unit ?? ''}</Text>
              </View>
              <Text style={Type.footnote}>{otherTotals.length ? `+ ${formatCardTotals(otherTotals)} · ` : ''}{rows.length} {rows.length === 1 ? 'card' : 'cards'}</Text>
            </View>
            <Group header="Your cards">
              {rows.map((r) => {
                const total = cardTotalCents(r)
                const pending = total == null && loading
                return (
                  <GroupRow
                    key={r.device.id}
                    iconNode={<TapGlyph size={18} color={Colors.gold} />}
                    title={r.device.label}
                    subtitle={`${shortAddress(r.agentPub) || 'No agent key'}${r.device.status !== 'active' ? ` · ${statusLabel(r.device.status)}` : ''}`}
                    mono={r.device.status === 'active'}
                    subtitleColor={r.device.status !== 'active' ? statusColor(r.device.status) : undefined}
                    value={pending ? '…' : total == null ? '—' : formatAmount(total)}
                    valueColor={Colors.white}
                    valueSub={r.unit ?? undefined}
                    chevron
                    last={false}
                    onPress={() => router.push(`/agent/${r.device.id}`)}
                    accessibilityLabel={`${r.device.label}, balance ${total == null ? 'unknown' : `${formatAmount(total)} ${r.unit}`}`}
                  />
                )
              })}
              <GroupRow icon="add" title="Link another card" iconColor={Colors.gold} titleColor={Colors.goldText} onPress={linkDevice} last />
            </Group>
          </>
        )}
      </ScrollView>
      {rows.length === 0 && (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <Button label="Link a card" onPress={linkDevice} fullWidth />
        </View>
      )}
    </SafeAreaView>
  )
}

function EmptyAgents() {
  return (
    <View style={styles.empty}>
      <CardFace label="Your card" caption="Tap to pay" status="Not linked yet" maxWidth={300} style={styles.emptyCard} />
      <Text style={[Type.title2, styles.center]} accessibilityRole="header">No cards yet</Text>
      <Text style={[Type.subhead, styles.center, styles.emptyDesc]}>Link an NFC card or sticker, then pay by tapping it.</Text>
      <Group style={styles.steps}>
        {['Tap it on your phone', 'It gets its own agent', 'Top it up to start paying'].map((t, i, all) => (
          <GroupRow
            key={t}
            iconNode={<Text style={styles.stepNum} maxFontSizeMultiplier={1.3}>{i + 1}</Text>}
            title={t}
            last={i === all.length - 1}
          />
        ))}
      </Group>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  content: { paddingHorizontal: Layout.gutter },
  contentEmpty: { flexGrow: 1 },
  titleWrap: { marginHorizontal: -Layout.gutter },
  summary: { marginTop: Spacing.md, paddingHorizontal: Layout.gutter },
  summaryRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  summaryValue: { ...Type.largeTitle, ...Type.num, flexShrink: 1 },
  summaryUnit: { ...Type.headline, color: Colors.labelSecondary },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: 8 },
  empty: { flex: 1, justifyContent: 'center', paddingVertical: 16 },
  emptyCard: { marginBottom: 24 },
  center: { textAlign: 'center' },
  emptyDesc: { marginTop: 8, alignSelf: 'center', maxWidth: 320 },
  steps: { marginTop: 24 },
  stepNum: { ...Type.headline, ...Type.num, color: Colors.goldText },
})
