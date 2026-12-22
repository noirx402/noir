/**
 * Swap one token for another on the Stellar DEX (DESIGN.md → Money screens).
 * The route comes from Horizon's path finder; the wallet signs one path
 * payment to itself that delivers at least the minimum or fails whole.
 */
import { useEffect, useMemo, useState } from 'react'
import { TokenIcon } from '@/components/TokenIcon'
import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter, useGlobalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import { Colors, Spacing, FontScaleCap, Layout, Type } from '@/constants/theme'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { NumericKeypad } from '@/components/NumericKeypad'
import { PressableScale } from '@/components/brand/PressableScale'
import { ErrorMessage } from '@/components/ErrorMessage'
import { SignSheet } from '@/components/popup/Popup'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { AssetChip, AmountText } from '@/screens/SendScreen'
import { useAppStore } from '@/store/useAppStore'
import { stellarService } from '@/services/stellar-service'
import { KNOWN_ASSETS, knownAsset } from '@/domain/assets'
import { minReceive, rate, sameAsset, swapLabel, DEFAULT_SLIPPAGE_BPS, type SwapAsset } from '@/domain/swap'
import { spendableBalance, minimumBalance, toStellarAmount, BASE_FEE_XLM } from '@/lib/stellarAccount'
import { TRUSTLINE_RESERVE_XLM, swapTokens } from '@/lib/tokens'
import { openReceipt } from '@/lib/receipt'

const idOf = (a: SwapAsset) => (a === 'native' ? 'native' : `${a.code}:${a.issuer}`)

export function SwapScreen() {
  const router = useRouter()
  const params = useGlobalSearchParams()
  const { balance, network } = useAppStore()
  const tokens = balance.tokens ?? []

  // From: XLM or a held token. To: XLM, held tokens, or a verified token for this network.
  const fromOptions: { asset: SwapAsset; sub: string }[] = useMemo(() => [
    { asset: 'native', sub: `${fmt(spendableBalance(balance.xlm, balance.subentryCount ?? 0))} available` },
    ...tokens.map((t) => ({ asset: { code: t.code, issuer: t.issuer } as SwapAsset, sub: `${fmt(Number(t.balance))} · ${knownAsset(network, t)?.domain ?? short(t.issuer)}` })),
  ], [balance, network])
  const toOptions: { asset: SwapAsset; sub: string }[] = useMemo(() => {
    const out = [...fromOptions]
    for (const k of KNOWN_ASSETS[network]) {
      if (!out.some((o) => o.asset !== 'native' && o.asset.code === k.code && o.asset.issuer === k.issuer)) {
        out.push({ asset: { code: k.code, issuer: k.issuer }, sub: `${k.domain} · adds the token` })
      }
    }
    return out
  }, [fromOptions, network])

  const initialFrom = typeof params?.from === 'string' ? fromOptions.find((o) => idOf(o.asset) === params.from)?.asset : undefined
  const [from, setFrom] = useState<SwapAsset>(initialFrom ?? 'native')
  const usdc = toOptions.find((o) => o.asset !== 'native' && o.asset.code === 'USDC')?.asset
  const [to, setTo] = useState<SwapAsset>(usdc && !sameAsset(usdc, initialFrom ?? 'native') ? usdc : 'native')
  const [picking, setPicking] = useState<'from' | 'to' | null>(null)
  const [amount, setAmount] = useState('')
  const [quote, setQuote] = useState<{ receive: string; path: SwapAsset[]; for: string } | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)

  const amountNum = parseFloat(amount) || 0
  const reserve = minimumBalance(balance.subentryCount ?? 0)
  const addsTrustline = to !== 'native' && !tokens.some((t) => t.code === to.code && t.issuer === to.issuer)
  const fromToken = from === 'native' ? null : tokens.find((t) => t.code === from.code && t.issuer === from.issuer)
  const available = from === 'native'
    ? Math.max(0, spendableBalance(balance.xlm, balance.subentryCount ?? 0) - (addsTrustline ? TRUSTLINE_RESERVE_XLM : 0))
    : Math.max(0, Number(fromToken?.balance ?? 0) - Number(fromToken?.sellingLiabilities ?? 0))
  const xlmShort = balance.xlm - reserve < BASE_FEE_XLM + (addsTrustline ? TRUSTLINE_RESERVE_XLM : 0)
  const tooMuch = amountNum > available
  const key = `${idOf(from)}>${idOf(to)}:${amount}`

  // Fresh quote 400ms after the amount or the pair changes.
  useEffect(() => {
    setQuote(null)
    setError(null)
    if (amountNum <= 0 || sameAsset(from, to)) return
    let live = true
    setQuoting(true)
    const t = setTimeout(async () => {
      try {
        const q = await stellarService.swapQuote({ from, to, amount: toStellarAmount(amountNum) })
        if (!live) return
        if (!q || Number(q.receive) <= 0) setError(`No market for ${swapLabel(from)} → ${swapLabel(to)} right now.`)
        else setQuote({ ...q, for: key })
      } catch {
        if (live) setError('Couldn’t get a price from Stellar. Check your connection.')
      } finally {
        if (live) setQuoting(false)
      }
    }, 400)
    return () => { live = false; clearTimeout(t) }
  }, [key])

  const min = quote ? safeMin(quote.receive) : null
  const ready = !!quote && quote.for === key && !!min && !tooMuch && !xlmShort && amountNum > 0

  const flip = () => { setFrom(to); setTo(from); setAmount('') }
  const choose = (a: SwapAsset) => {
    if (picking === 'from') { if (sameAsset(a, to)) setTo(from); setFrom(a) }
    else { if (sameAsset(a, from)) setFrom(to); setTo(a) }
    setPicking(null); setAmount('')
  }

  const doSwap = async () => {
    if (!quote || !min) return
    setBusy(true)
    try {
      const sent = toStellarAmount(amountNum)
      const hash = await swapTokens({ from, to, sendAmount: sent, minReceive: min, path: quote.path })
      setConfirm(false)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      openReceipt(router, {
        title: `Swapped ${swapLabel(from)} → ${swapLabel(to)}`,
        amountCents: Math.round(amountNum * 100),
        assetCode: swapLabel(from),
        direction: 'out',
        status: 'confirmed',
        createdAt: new Date().toISOString(),
        counterpartyLabel: 'Received at least',
        counterparty: `${min} ${swapLabel(to)}`,
        hash,
        note: 'Swapped on the Stellar DEX',
      })
    } catch (e: any) {
      setConfirm(false)
      setError(e?.message ?? String(e))
    } finally {
      setBusy(false)
    }
  }

  const list = picking === 'from' ? fromOptions : toOptions
  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Swap" onBackPress={() => router.back()} />
      <View style={styles.area}>
        <View style={styles.pair}>
          <AssetChip code={swapLabel(from)} asset={from} onPress={() => setPicking(picking === 'from' ? null : 'from')} />
          <PressableScale onPress={flip} accessibilityRole="button" accessibilityLabel="Swap direction" style={styles.flip}>
            <Ionicons name="swap-horizontal" size={20} color={Colors.gold} />
          </PressableScale>
          <AssetChip code={swapLabel(to)} asset={to} onPress={() => setPicking(picking === 'to' ? null : 'to')} />
        </View>
        {picking && (
          <ScrollView style={styles.list} nestedScrollEnabled showsVerticalScrollIndicator={false}>
            {list.map((o, i) => {
              const on = sameAsset(o.asset, picking === 'from' ? from : to)
              return (
                <PressableScale key={idOf(o.asset)} style={[styles.option, i > 0 && styles.optionSep]} onPress={() => choose(o.asset)} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`${picking === 'from' ? 'Pay with' : 'Get'} ${swapLabel(o.asset)}`}>
                  <TokenIcon asset={o.asset} size={32} />
                  <View style={styles.optionBody}>
                    <Text style={styles.optionText} numberOfLines={1}>{swapLabel(o.asset)}</Text>
                    <Text style={styles.optionSub} numberOfLines={1}>{o.sub}</Text>
                  </View>
                  {on ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : null}
                </PressableScale>
              )
            })}
          </ScrollView>
        )}
        <AmountText value={amount} asset={swapLabel(from)} />
        <View style={styles.availRow}>
          <Text style={styles.avail} numberOfLines={1} adjustsFontSizeToFit>Available {fmt(available)} {swapLabel(from)}</Text>
          <PressableScale style={styles.maxPill} onPress={() => setAmount(toStellarAmount(available))} disabled={available <= 0} accessibilityRole="button" accessibilityLabel="Swap the maximum">
            <Text style={styles.maxText}>Max</Text>
          </PressableScale>
        </View>
        <Text style={styles.receive} numberOfLines={2} maxFontSizeMultiplier={FontScaleCap.row}>
          {quoting ? 'Getting a price…' : quote ? `You get ≈ ${fmt(Number(quote.receive))} ${swapLabel(to)}` : ' '}
        </Text>
        <Text style={styles.fee} maxFontSizeMultiplier={FontScaleCap.row}>
          Network fee {toStellarAmount(BASE_FEE_XLM * (addsTrustline ? 2 : 1))} XLM{addsTrustline ? ` · adds ${swapLabel(to)} (${TRUSTLINE_RESERVE_XLM} XLM reserve)` : ''}
        </Text>
        {error ? <ErrorMessage message={error} variant="inline" />
          : tooMuch ? <Text style={styles.warn}>More than you have</Text>
          : xlmShort ? <Text style={styles.warn}>{addsTrustline ? `Getting ${swapLabel(to)} sets aside ${TRUSTLINE_RESERVE_XLM} XLM, plus the fee. Add XLM first.` : 'You need a little XLM for the network fee.'}</Text>
          : null}
      </View>
      <NumericKeypad value={amount} onChangeValue={setAmount} allowDecimal />
      <View style={styles.footer}>
        <Button label="Review swap" onPress={() => setConfirm(true)} disabled={!ready} fullWidth />
      </View>

      <SignSheet
        visible={confirm}
        title={`Swap ${toStellarAmount(amountNum)} ${swapLabel(from)}?`}
        message="The swap goes through only if you get at least the minimum."
        warning="Prices move. If the price drops below the minimum, nothing is swapped but the network fee is still spent."
        details={quote && min ? [
          { label: 'You get about', value: `${quote.receive} ${swapLabel(to)}` },
          { label: `Minimum (${DEFAULT_SLIPPAGE_BPS / 100}% slippage)`, value: `${min} ${swapLabel(to)}`, emphasis: true },
          { label: 'Rate', value: `1 ${swapLabel(from)} ≈ ${rate(toStellarAmount(amountNum), quote.receive).toPrecision(4)} ${swapLabel(to)}` },
          { label: 'Route', value: [swapLabel(from), ...quote.path.map(swapLabel), swapLabel(to)].join(' → ') },
          ...(to !== 'native' ? [{ label: `${swapLabel(to)} issuer`, value: knownAsset(network, to)?.domain ?? short(to.issuer), mono: !knownAsset(network, to) }] : []),
          ...(addsTrustline ? [{ label: 'Adds token', value: `${swapLabel(to)} (${TRUSTLINE_RESERVE_XLM} XLM reserve)` }] : []),
          { label: 'Network fee', value: `${toStellarAmount(BASE_FEE_XLM * (addsTrustline ? 2 : 1))} XLM` },
        ] : []}
        signLabel="Sign & swap"
        onSign={doSwap}
        onClose={() => setConfirm(false)}
        loading={busy}
      />
      <ProcessingOverlay
        visible={busy}
        title={`Swapping ${swapLabel(from)} → ${swapLabel(to)}`}
        subtitle="on the Stellar DEX"
        steps={[{ label: 'Signed with your wallet', state: 'done' }, { label: 'Submitting to Stellar', state: 'active' }, { label: 'Receipt', state: 'pending' }]}
      />
    </SafeAreaView>
  )
}

function safeMin(receive: string): string | null {
  try { return minReceive(receive) } catch { return null }
}
function short(g: string) { return `${g.slice(0, 4)}…${g.slice(-4)}` }
function fmt(n: number) {
  return n >= 1 ? (Math.floor(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toLocaleString('en-US', { maximumFractionDigits: 7 })
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  area: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: Layout.gutter, minHeight: 0 },
  pair: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, maxWidth: '100%' },
  flip: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  // Inset-grouped picker, capped so the keypad never leaves the screen.
  list: { alignSelf: 'stretch', flexGrow: 0, maxHeight: 176, borderRadius: Layout.groupRadius, backgroundColor: Colors.groupedBg },
  option: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: Layout.rowHeightCompact, paddingHorizontal: Layout.gutter, paddingVertical: 8 },
  optionSep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.separator, marginLeft: Layout.gutter, paddingLeft: 0 },
  optionBody: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  optionText: { ...Type.body, color: Colors.white },
  optionSub: { ...Type.footnote, flexShrink: 1, color: Colors.labelSecondary, textAlign: 'right' },
  availRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, maxWidth: '100%' },
  avail: { ...Type.subhead, flexShrink: 1, color: Colors.labelSecondary, fontVariant: ['tabular-nums'] },
  maxPill: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 16, backgroundColor: Colors.groupedBg },
  maxText: { ...Type.subhead, fontWeight: '600', color: Colors.gold },
  receive: { ...Type.headline, color: Colors.white, textAlign: 'center', fontVariant: ['tabular-nums'] },
  fee: { ...Type.footnote, color: Colors.labelTertiary, textAlign: 'center' },
  warn: { ...Type.footnote, color: Colors.warning, textAlign: 'center' },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
