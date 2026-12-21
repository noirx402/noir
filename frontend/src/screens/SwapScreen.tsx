/**
 * Swap one token for another on the Stellar DEX (DESIGN.md → Money screens).
 * The route comes from Horizon's path finder; the wallet signs one path
 * payment to itself that delivers at least the minimum or fails whole.
 */
import { useEffect, useMemo, useState } from 'react'
import { View, Text, StyleSheet, SafeAreaView } from 'react-native'
import { useRouter, useGlobalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import { Colors, Spacing, FontSize, FontWeight } from '@/constants/theme'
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
          <AssetChip code={swapLabel(from)} onPress={() => setPicking(picking === 'from' ? null : 'from')} />
          <PressableScale onPress={flip} accessibilityRole="button" accessibilityLabel="Swap direction" style={styles.flip}>
            <Ionicons name="swap-horizontal" size={20} color={Colors.gold} />
          </PressableScale>
          <AssetChip code={swapLabel(to)} onPress={() => setPicking(picking === 'to' ? null : 'to')} />
        </View>
        {picking && (
          <View style={styles.list}>
            {list.map((o) => (
              <PressableScale key={idOf(o.asset)} style={[styles.option, sameAsset(o.asset, picking === 'from' ? from : to) && styles.optionOn]} onPress={() => choose(o.asset)} accessibilityRole="button" accessibilityLabel={`${picking === 'from' ? 'Pay with' : 'Get'} ${swapLabel(o.asset)}`}>
                <Text style={styles.optionText}>{swapLabel(o.asset)}</Text>
                <Text style={styles.optionSub}>{o.sub}</Text>
              </PressableScale>
            ))}
          </View>
        )}
        <AmountText value={amount} asset={swapLabel(from)} />
        <View style={styles.availRow}>
          <Text style={styles.avail}>Available {fmt(available)} {swapLabel(from)}</Text>
          <PressableScale style={styles.maxPill} onPress={() => setAmount(toStellarAmount(available))} disabled={available <= 0} accessibilityRole="button" accessibilityLabel="Swap the maximum">
            <Text style={styles.maxText}>Max</Text>
          </PressableScale>
        </View>
        <Text style={styles.receive}>
          {quoting ? 'Getting a price…' : quote ? `You get ≈ ${fmt(Number(quote.receive))} ${swapLabel(to)}` : ' '}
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
        message="Prices move. The swap goes through only if you get at least the minimum; otherwise nothing is spent but the fee."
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
  area: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 20 },
  pair: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  flip: { padding: 8 },
  list: { alignSelf: 'stretch', gap: 6 },
  option: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: Spacing.md, paddingVertical: 10, borderRadius: 12, backgroundColor: Colors.midGrey },
  optionOn: { borderWidth: 1, borderColor: Colors.gold },
  optionText: { fontSize: FontSize.sm, color: Colors.white, fontWeight: FontWeight.medium },
  optionSub: { fontSize: FontSize.xs, color: Colors.mutedWhite },
  availRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avail: { fontSize: FontSize.sm, color: Colors.mutedWhite },
  maxPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: Colors.midGrey },
  maxText: { fontSize: FontSize.sm - 1, color: Colors.gold, fontWeight: FontWeight.medium },
  receive: { fontSize: FontSize.md, color: Colors.cream },
  warn: { fontSize: FontSize.sm, color: Colors.warning, textAlign: 'center' },
  footer: { paddingHorizontal: 20, paddingTop: Spacing.sm, paddingBottom: Spacing.lg },
})
