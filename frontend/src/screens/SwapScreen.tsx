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
import { GroupedSection, ListRow, TextAction } from '@/components/ui/List'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { NumericKeypad } from '@/components/NumericKeypad'
import { PressableScale } from '@/components/brand/PressableScale'
import { ErrorMessage } from '@/components/ErrorMessage'
import { SignSheet } from '@/components/popup/Popup'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { AssetChip, AmountText, exactAmount, formatAvailable, isUnconfirmed } from '@/screens/SendScreen'
import { useAppStore } from '@/store/useAppStore'
import { stellarService } from '@/services/stellar-service'
import { KNOWN_ASSETS, knownAsset } from '@/domain/assets'
import { minReceive, rate, sameAsset, swapLabel, DEFAULT_SLIPPAGE_BPS, type SwapAsset } from '@/domain/swap'
import { spendableBalance, minimumBalance, toStellarAmount, BASE_FEE_XLM } from '@/lib/stellarAccount'
import { TRUSTLINE_RESERVE_XLM, swapTokens } from '@/lib/tokens'
import { openReceipt } from '@/lib/receipt'

const fmt = formatAvailable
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
  /** The price couldn't be fetched: offer another go (bumping `attempt` asks again). */
  const [quoteFailed, setQuoteFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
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
    setQuoteFailed(false)
    // Also clears “Getting a price…” when the amount is deleted mid-quote.
    if (amountNum <= 0 || sameAsset(from, to)) { setQuoting(false); return }
    let live = true
    setQuoting(true)
    const t = setTimeout(async () => {
      try {
        const q = await stellarService.swapQuote({ from, to, amount: toStellarAmount(amountNum) })
        if (!live) return
        if (!q || Number(q.receive) <= 0) setError(`Nobody is trading ${swapLabel(from)} for ${swapLabel(to)} at this amount right now. Try a smaller amount or another token.`)
        else setQuote({ ...q, for: key })
      } catch {
        if (live) { setError('Couldn’t get a price from Stellar. Check your connection and try again.'); setQuoteFailed(true) }
      } finally {
        if (live) setQuoting(false)
      }
    }, 400)
    return () => { live = false; clearTimeout(t) }
  }, [key, attempt])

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
      const { hash, received } = await swapTokens({ from, to, sendAmount: sent, minReceive: min, path: quote.path })
      setConfirm(false)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      openReceipt(router, {
        title: `Swapped ${swapLabel(from)} → ${swapLabel(to)}`,
        // Not rounded to cents: the receipt shows every decimal that was swapped.
        amountCents: amountNum * 100,
        assetCode: swapLabel(from),
        direction: 'out',
        status: 'confirmed',
        createdAt: new Date().toISOString(),
        // The exact amount when Stellar's result says it; the guaranteed minimum otherwise.
        counterpartyLabel: received ? 'Received' : 'Received at least',
        counterparty: `${exactAmount(Number(received ?? min))} ${swapLabel(to)}`,
        hash,
        note: 'Swapped on the Stellar DEX',
      })
    } catch (e: any) {
      setConfirm(false)
      const raw = e?.message ? String(e.message) : String(e)
      setError(isUnconfirmed(raw)
        ? 'Stellar didn’t answer in time, so this swap may still go through. Check your balances before you try again.'
        : raw)
    } finally {
      setBusy(false)
    }
  }

  const list = picking === 'from' ? fromOptions : toOptions
  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Swap" onBackPress={() => router.back()} />
      <ScrollView style={styles.flex} contentContainerStyle={styles.area} alwaysBounceVertical={false} showsVerticalScrollIndicator={false}>
        <View style={styles.pair}>
          <AssetChip code={swapLabel(from)} asset={from} onPress={() => setPicking(picking === 'from' ? null : 'from')} />
          <PressableScale onPress={flip} accessibilityRole="button" accessibilityLabel="Swap direction" style={styles.flip}>
            <Ionicons name="swap-horizontal" size={20} color={Colors.gold} />
          </PressableScale>
          <AssetChip code={swapLabel(to)} asset={to} onPress={() => setPicking(picking === 'to' ? null : 'to')} />
        </View>
        {picking ? (
          <GroupedSection first header={picking === 'from' ? 'Pay with' : 'Get'} style={styles.stretch}>
            {list.map((o) => {
              const on = sameAsset(o.asset, picking === 'from' ? from : to)
              return (
                <ListRow
                  key={idOf(o.asset)}
                  iconNode={<TokenIcon asset={o.asset} size={30} />}
                  title={swapLabel(o.asset)}
                  subtitle={o.sub}
                  right={on ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : undefined}
                  onPress={() => choose(o.asset)}
                  accessibilityLabel={`${picking === 'from' ? 'Pay with' : 'Get'} ${swapLabel(o.asset)}, ${o.sub}${on ? ', selected' : ''}`}
                />
              )
            })}
          </GroupedSection>
        ) : (
          <>
            <AmountText value={amount} asset={swapLabel(from)} />
            <View style={styles.availRow}>
              <Text style={styles.avail} numberOfLines={1} adjustsFontSizeToFit>Available {fmt(available)} {swapLabel(from)}</Text>
              <PressableScale style={styles.maxPill} onPress={() => setAmount(toStellarAmount(available))} disabled={available <= 0} accessibilityRole="button" accessibilityLabel="Swap the maximum">
                <Text style={styles.maxText}>Max</Text>
              </PressableScale>
            </View>
            {/* Why this is less than Send shows: the new token locks some XLM. */}
            {addsTrustline && from === 'native' ? <Text style={styles.fee} maxFontSizeMultiplier={FontScaleCap.row}>{TRUSTLINE_RESERVE_XLM} XLM is set aside to add {swapLabel(to)}</Text> : null}
            {/* Always one line tall, so the amount doesn't jump when the price lands. */}
            <Text style={styles.receive} maxFontSizeMultiplier={FontScaleCap.row} accessibilityLiveRegion="polite">
              {quoting ? 'Getting a price…' : quote ? `You get about ${fmt(Number(quote.receive))} ${swapLabel(to)}` : ' '}
            </Text>
            <Text style={styles.fee} maxFontSizeMultiplier={FontScaleCap.row}>
              Network fee {toStellarAmount(BASE_FEE_XLM * (addsTrustline ? 2 : 1))} XLM{addsTrustline && from !== 'native' ? `. Adding ${swapLabel(to)} sets aside ${TRUSTLINE_RESERVE_XLM} XLM.` : ''}
            </Text>
            {error ? <View style={styles.stretch}><ErrorMessage message={error} variant="inline" /></View>
              : tooMuch ? <Text style={styles.warn}>You have {exactAmount(available)} {swapLabel(from)} to swap. Enter a smaller amount.</Text>
              : xlmShort ? <Text style={styles.warn}>{addsTrustline ? `Getting ${swapLabel(to)} sets aside ${TRUSTLINE_RESERVE_XLM} XLM, plus the fee. Add XLM first.` : 'You need a little XLM for the network fee. Add XLM first.'}</Text>
              : null}
            {quoteFailed ? <TextAction label="Try again" icon="refresh" onPress={() => setAttempt((n) => n + 1)} /> : null}
          </>
        )}
      </ScrollView>
      <NumericKeypad value={amount} onChangeValue={(v) => { setPicking(null); setAmount(v) }} allowDecimal />
      <View style={styles.footer}>
        <Button label="Review swap" onPress={() => setConfirm(true)} disabled={!ready} fullWidth />
      </View>

      <SignSheet
        visible={confirm}
        title={`Swap ${exactAmount(amountNum)} ${swapLabel(from)} for ${swapLabel(to)}?`}
        message="The swap goes through only if you get at least the minimum."
        warning="Prices move. If the price drops below the minimum, nothing is swapped but the network fee is still spent."
        details={quote && min ? [
          { label: 'You get about', value: `${exactAmount(quote.receive)} ${swapLabel(to)}` },
          { label: `At least (${DEFAULT_SLIPPAGE_BPS / 100}% less)`, value: `${exactAmount(min)} ${swapLabel(to)}`, emphasis: true },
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
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  stretch: { alignSelf: 'stretch' },
  area: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: Layout.gutter, paddingVertical: Spacing.sm },
  pair: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, maxWidth: '100%' },
  flip: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  availRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, maxWidth: '100%' },
  avail: { ...Type.subhead, flexShrink: 1, color: Colors.labelSecondary, fontVariant: ['tabular-nums'] },
  maxPill: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 16, backgroundColor: Colors.groupedBg },
  maxText: { ...Type.subhead, fontWeight: '600', color: Colors.goldText },
  receive: { ...Type.headline, alignSelf: 'stretch', color: Colors.white, textAlign: 'center', fontVariant: ['tabular-nums'] },
  fee: { ...Type.footnote, alignSelf: 'stretch', color: Colors.labelTertiary, textAlign: 'center' },
  warn: { ...Type.footnote, alignSelf: 'stretch', color: Colors.warning, textAlign: 'center' },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
