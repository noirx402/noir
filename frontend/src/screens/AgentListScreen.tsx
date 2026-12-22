import { useCallback, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, RefreshControl } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useFocusEffect, useRouter } from 'expo-router'
import { TapGlyph } from '@/components/brand/BrandGlyph'
import { useAppStore } from '@/store/useAppStore'
import { x402 } from '@/domain/x402'
import type { Device } from '@/types'
import { formatAmount, shortAddress } from '@/lib/txFormat'
import { cardTotalCents } from '@/lib/cardBalances'
import { logger } from '@/lib/logger'
import { Colors, Fonts, FontScaleCap, Layout, Type } from '@/constants/theme'
import { Group, GroupRow } from '@/components/ui/List'
import { CardFace } from '@/components/ui/CardFace'
import { Button } from '@/components/Button'

interface AgentRow {
  device: Device
  agentPub?: string
  /** Agent wallet XLM, in cents (2-dp display units). null = not loaded. */
  agentCents: number | null
  /** Escrow tap balance, in cents. null = not loaded / unavailable. */
  tapCents: number | null
}

/** Agents tab: one row per linked card's payment agent. */
export function AgentListScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { devices, user } = useAppStore()
  const [rows, setRows] = useState<AgentRow[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    const linked = devices.filter((d) => !!d.agentPublicKey)
    // Show the cards immediately; balances fill in when the reads return.
    setRows((prev) => linked.map((d) => prev.find((r) => r.device.id === d.id) ?? { device: d, agentPub: d.agentPublicKey, agentCents: null, tapCents: null }))
    try {
      // Self-heal local agent metadata from the persisted device list.
      await x402.syncAgentsFromDevices(linked.map((d) => ({
        deviceUidHash: d.deviceUidHash, agentPublicKey: d.agentPublicKey, label: d.label, createdAt: d.createdAt,
      })))
    } catch { /* non-critical */ }

    const agents = await x402.listAgents().catch(() => [])
    const next = await Promise.all(linked.map(async (d): Promise<AgentRow> => {
      const agent = agents.find((a) => a.deviceHash === d.deviceUidHash) ?? agents.find((a) => a.publicKey === d.agentPublicKey)
      let tapCents: number | null = null
      if (user?.stellarPublicKey) {
        try {
          tapCents = Number((await x402.getEscrowBalance(d.deviceUidHash, user.stellarPublicKey)) / 100_000n)
        } catch (e: any) {
          logger.debug('agents: escrow read failed', e?.message)
        }
      }
      return {
        device: d,
        agentPub: agent?.publicKey ?? d.agentPublicKey,
        agentCents: agent ? Math.round(agent.balanceStroops / 100_000) : null,
        tapCents,
      }
    }))
    setRows(next)
    setLoading(false)
  }, [devices, user?.stellarPublicKey])

  useFocusEffect(useCallback(() => { load() }, [load]))

  const onRefresh = async () => {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }

  const totalCards = rows.reduce((s, r) => s + (cardTotalCents(r) ?? 0), 0)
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
        <Text style={[Type.largeTitle, styles.largeTitle]} accessibilityRole="header">Agents</Text>
        {rows.length === 0 ? (
          <EmptyAgents />
        ) : (
          <>
            <Text style={Type.subhead}>Each card pays through its own agent.</Text>
            {/* Summary: what's on all cards, amount and unit on one baseline. */}
            <View style={styles.summary} accessibilityLabel={`${formatAmount(totalCards)} XLM on ${rows.length} ${rows.length === 1 ? 'card' : 'cards'}`}>
              <Text style={Type.footnote}>On your cards</Text>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={FontScaleCap.display}>{formatAmount(totalCards)}</Text>
                <Text style={styles.summaryUnit} maxFontSizeMultiplier={FontScaleCap.display}>XLM</Text>
              </View>
              <Text style={Type.footnote}>{rows.length} {rows.length === 1 ? 'card' : 'cards'}</Text>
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
                    valueSub="XLM"
                    chevron
                    last={false}
                    onPress={() => router.push(`/agent/${r.device.id}`)}
                    accessibilityLabel={`${r.device.label}, balance ${total == null ? 'unknown' : formatAmount(total)} XLM`}
                  />
                )
              })}
              <GroupRow icon="add" title="Link another card" titleColor={Colors.gold} onPress={linkDevice} last />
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
      <Text style={[Type.subhead, styles.center, styles.emptyDesc]}>Link an NFC card or sticker and it gets an agent that pays when you tap.</Text>
      <Group style={styles.steps}>
        {['Tap your card on the back of the phone', 'Its agent wallet is created on Stellar', 'Top it up — taps pay without signing each time'].map((t, i, all) => (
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
  largeTitle: { paddingTop: 8, paddingBottom: 4 },
  summary: { marginTop: 24, gap: 2 },
  summaryRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  summaryValue: { flexShrink: 1, fontWeight: '700', fontSize: 34, color: Colors.white, fontVariant: ['tabular-nums'] },
  summaryUnit: { fontSize: 17, fontWeight: '600', color: Colors.labelSecondary },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: 8 },
  empty: { flex: 1, justifyContent: 'center', paddingVertical: 16 },
  emptyCard: { marginBottom: 24 },
  center: { textAlign: 'center' },
  emptyDesc: { marginTop: 8, alignSelf: 'center', maxWidth: 320 },
  steps: { marginTop: 24 },
  stepNum: { fontSize: 15, fontWeight: '600', color: Colors.gold, fontVariant: ['tabular-nums'] },
})
