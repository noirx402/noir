/**
 * Pay a QR Ph code (opened by the scanner when it sees one). Pesos reach the
 * merchant's bank or e-wallet through Gaian; the wallet pays Gaian in USDC
 * (default) or XLM with a Stellar transaction it checks and signs itself.
 *
 * Fees are shown separately: Gaian's fee, Noir's service fee (Gaian's
 * tenant fee, which is how Noir earns from QR payments) and the Stellar
 * network fee, which goes to the network, not to Noir.
 */
import { useEffect, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, Linking } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter, useLocalSearchParams } from 'expo-router'
import * as Haptics from 'expo-haptics'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { GroupedRow, GroupedSection, SectionLabel } from '@/components/ui/List'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/components/Button'
import { NumericKeypad } from '@/components/NumericKeypad'
import { ErrorMessage } from '@/components/ErrorMessage'
import { SignSheet } from '@/components/popup/Popup'
import { ErrorState } from '@/components/ui/ErrorState'
import { Segmented } from '@/components/ui/Segmented'
import { VerifyingPulse } from '@/components/brand/VerifyingPulse'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { AmountText, exactAmount, formatAvailable, isUnconfirmed } from '@/screens/SendScreen'
import { useAppStore } from '@/store/useAppStore'
import { walletService } from '@/services/wallet'
import { parseQrPh } from '@/lib/qrph'
import { openReceipt } from '@/lib/receipt'
import { refreshBalances } from '@/lib/tokens'
import { spendableBalance, BASE_FEE_XLM, toStellarAmount } from '@/lib/stellarAccount'
import { GaianTxRefused } from '@/domain/gaianTx'
import {
  qrPhAvailable, gaianStanding, kycUrl, quoteQrPh, payQrPh, waitForQrPhOrder, usdcRef, KycRequiredError, xlmLimitFor,
  type QrPhQuote, type GaianStanding,
} from '@/services/qrphPay'

type Step = 'checking' | 'kyc' | 'amount' | 'quoting' | 'review' | 'error'

async function secret(): Promise<string> {
  const keys = await walletService.loadKeys()
  if (!keys?.stellarSecret) throw new Error('Unlock your wallet first.')
  return keys.stellarSecret
}

const peso = (n: number | string) => `₱${Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function PayQrPhScreen() {
  const router = useRouter()
  const { qr } = useLocalSearchParams<{ qr?: string }>()
  const { balance } = useAppStore()
  const code = qr ? parseQrPh(qr) : null

  const [step, setStep] = useState<Step>('checking')
  const [standing, setStanding] = useState<GaianStanding>('NOT_STARTED')
  const [amount, setAmount] = useState(code?.amount ?? '')
  const [quote, setQuote] = useState<QrPhQuote | null>(null)
  const [source, setSource] = useState<'USDC' | 'XLM'>('USDC')
  // XLM source: the most XLM the user confirms (live price + 2 %). The order may not exceed it.
  const [xlmMax, setXlmMax] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [paying, setPaying] = useState(false)
  const [status, setStatus] = useState('Submitting to Stellar')

  const usdc = usdcRef()
  const usdcHeld = balance.tokens?.find((t) => t.code === usdc.code && t.issuer === usdc.issuer)
  const usdcAvailable = Number(usdcHeld?.balance ?? 0) - Number(usdcHeld?.sellingLiabilities ?? 0)
  const xlmAvailable = spendableBalance(balance.xlm, balance.subentryCount ?? 0)

  const checkStanding = async () => {
    setStep('checking'); setError(null)
    try {
      const s = await gaianStanding(await secret())
      setStanding(s)
      setStep(s === 'APPROVED' ? 'amount' : 'kyc')
    } catch (e: any) {
      setError(e?.message ?? String(e)); setStep('error')
    }
  }
  useEffect(() => { if (code && qrPhAvailable()) checkStanding() }, [])
  useEffect(() => {
    setXlmMax(null)
    if (source !== 'XLM' || !quote) return
    let live = true
    xlmLimitFor(quote.settlementAmount)
      .then((m) => { if (!live) return; if (m) setXlmMax(m); else setError('No XLM → USDC market right now. Pay with USDC instead.') })
      .catch(() => { if (live) setError('Couldn’t get the XLM price. Try again or pay with USDC.') })
    return () => { live = false }
  }, [source, quote])

  const getQuote = async () => {
    setStep('quoting'); setError(null)
    try {
      setQuote(await quoteQrPh(await secret(), code!.raw, Number(amount)))
      setStep('review')
    } catch (e: any) {
      if (e instanceof KycRequiredError) { setStep('kyc'); return }
      setError(e?.message ?? String(e)); setStep('amount')
    }
  }

  const pay = async () => {
    if (!quote) return
    setPaying(true); setStatus('Checking Gaian’s transaction')
    let sent = false
    try {
      const s = await secret()
      const r = await payQrPh(s, quote, source, source === 'XLM' ? xlmMax ?? undefined : undefined)
      sent = true
      setStatus('Paying the merchant')
      const done = await waitForQrPhOrder(s, r.orderId, setStatus)
      await refreshBalances((await walletService.loadKeys())!.stellarPublic).catch(() => {})
      setConfirm(false)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      openReceipt(router, {
        title: `Paid ${code!.merchantName}`,
        amountCents: Math.round(quote.fiatAmount * 100),
        assetCode: 'PHP',
        direction: 'out',
        status: done.done && done.status === 10 ? 'confirmed' : done.done ? 'failed' : 'pending',
        createdAt: new Date().toISOString(),
        counterpartyLabel: 'QR Ph',
        counterparty: [code!.merchantName, code!.city].filter(Boolean).join(', '),
        hash: r.hash,
        note: `${r.checked.spend} ${r.checked.spendAsset} via Gaian · ${done.statusLabel}`,
      })
    } catch (e: any) {
      setConfirm(false)
      const raw = e?.message ? String(e.message) : String(e)
      setError(e instanceof GaianTxRefused ? `${e.message}. Nothing was signed.`
        : sent ? 'Your payment was sent, but Noir couldn’t check that the shop got it. Ask the shop before you pay again.'
        : isUnconfirmed(raw) ? 'No answer in time, so this payment may still go through. Check your balance before you pay again.'
        : raw)
      setStep('review')
    } finally {
      setPaying(false)
    }
  }

  if (!code) {
    return <SafeAreaView style={styles.container}><ErrorState icon="qr-code-outline" tone="warning" title="Not a QR Ph code" message="This code isn’t a QR Ph payment, or it’s damaged. Ask the shop to show it again." primary={{ label: 'Close', onPress: () => router.back() }} /></SafeAreaView>
  }
  if (!qrPhAvailable()) {
    return <SafeAreaView style={styles.container}><ErrorState icon="cloud-offline-outline" tone="warning" title="QR Ph isn’t set up" message="This build has no payment gateway configured, so it can’t pay QR Ph codes." primary={{ label: 'Close', onPress: () => router.back() }} /></SafeAreaView>
  }

  const header = <ScreenHeader title="Pay QR Ph" onBackPress={() => router.back()} />
  const merchantRows = (
    <GroupedSection style={styles.firstGroup}>
      <GroupedRow label="Merchant" value={code.merchantName} />
      {code.city ? <GroupedRow label="City" value={code.city} /> : null}
      <GroupedRow label="Network" value={code.scheme === 'com.p2pqrpay' ? 'QR Ph (InstaPay)' : 'QR Ph'} />
    </GroupedSection>
  )

  if (step === 'checking' || step === 'quoting') {
    return (
      <SafeAreaView style={styles.container}>{header}
        <View style={styles.center}><VerifyingPulse size={140} label={step === 'checking' ? 'Checking your Gaian account' : 'Getting the price'} /></View>
      </SafeAreaView>
    )
  }
  if (step === 'error') {
    return (
      <SafeAreaView style={styles.container}>{header}
        <ErrorState icon="cloud-offline-outline" title="Couldn’t reach Gaian" message="Check your connection and try again." details={error ?? undefined} primary={{ label: 'Try again', onPress: checkStanding }} secondary={{ label: 'Close', onPress: () => router.back() }} />
      </SafeAreaView>
    )
  }
  if (step === 'kyc') {
    const pending = standing === 'PENDING'
    return (
      <SafeAreaView style={styles.container}>{header}
      <ErrorState
        icon="id-card-outline" tone="warning"
        title={pending ? 'Your check is in review' : standing === 'REJECTED' ? 'Gaian couldn’t verify you' : 'Verify once to pay QR Ph'}
        message={pending
          ? 'Gaian is reviewing your identity check. Try again in a few minutes.'
          : 'Paying pesos goes through Gaian, a licensed payment partner, which checks your identity once. You do it on Gaian’s own page; Noir never sees your documents.'}
        primary={pending ? { label: 'Check again', onPress: checkStanding } : { label: 'Verify with Gaian', onPress: async () => { try { await Linking.openURL(await kycUrl(await secret())) } catch (e: any) { setError(e?.message) } } }}
        secondary={{ label: pending ? 'Close' : 'I’ve finished', onPress: pending ? () => router.back() : checkStanding }}
        details={error ?? undefined}
      />
      </SafeAreaView>
    )
  }

  if (step === 'review' && quote) {
    const need = Number(quote.settlementAmount)
    const short = source === 'USDC' ? usdcAvailable < need : xlmMax != null && xlmAvailable < Number(xlmMax)
    const fees = Number(quote.protocolFeeUsd ?? 0) + Number(quote.tenantFeeUsd ?? 0)
    return (
      <SafeAreaView style={styles.container}>{header}
        <ScrollView style={styles.flex} contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
          <View style={styles.hero}>
            <Text style={styles.heroLabel}>You’re paying</Text>
            <AmountText value={Number(quote.fiatAmount).toFixed(2)} asset="PHP" size={48} />
            <Text style={styles.heroSub}>About {exactAmount(need)} {quote.settlementCurrency}</Text>
          </View>
          {merchantRows}
          <View style={styles.sectionGap}><SectionLabel title="Pay with" inset /></View>
          <Segmented value={source} options={[{ value: 'USDC', label: `USDC · ${formatAvailable(usdcAvailable)}` }, { value: 'XLM', label: `XLM · ${formatAvailable(xlmAvailable)}` }]} onChange={setSource} />
          {source === 'USDC' && short ? <Text style={styles.warn}>You have {formatAvailable(usdcAvailable)} USDC. Swap some XLM to USDC, or pay with XLM.</Text> : null}
          {source === 'XLM' && short ? <Text style={styles.warn}>You have {formatAvailable(xlmAvailable)} XLM, less than this could cost. Pay with USDC, or add XLM.</Text> : null}
          <GroupedSection header="Fees">
            <GroupedRow label="Gaian fee" value={`$${Number(quote.protocolFeeUsd ?? 0).toFixed(2)}`} />
            <GroupedRow label="Noir service fee" value={`$${Number(quote.tenantFeeUsd ?? 0).toFixed(2)}`} />
            <GroupedRow label="Stellar network fee" value={`${toStellarAmount(BASE_FEE_XLM)} XLM`} />
          </GroupedSection>
          <GroupedSection style={styles.totalGroup}>
            <GroupedRow label="Merchant gets" value={peso(quote.fiatAmount)} emphasis />
            {source === 'XLM' && !xlmMax && !error ? <GroupedRow label="Most XLM you’ll spend" value="Getting the price…" /> : null}
            {source === 'XLM' && xlmMax ? <GroupedRow label="Most XLM you’ll spend" value={`${exactAmount(xlmMax)} XLM`} /> : null}
          </GroupedSection>
          {source === 'XLM' && xlmMax ? <Text style={styles.note}>That’s today’s price plus 2%, in case it moves. You usually spend less.</Text> : null}
          {error ? <View style={styles.errorWrap}><ErrorMessage message={error} variant="inline" /></View> : null}
        </ScrollView>
        <View style={styles.footer}>
          {source === 'USDC' && short
            ? <Button label="Swap to USDC" variant="secondary" onPress={() => router.push({ pathname: '/swap', params: { from: 'native' } })} fullWidth />
            : <Button label={`Pay ${peso(quote.fiatAmount)}`} icon="finger-print-outline" onPress={() => setConfirm(true)} disabled={source === 'XLM' && (!xlmMax || short)} fullWidth />}
        </View>
        <SignSheet
          visible={confirm}
          title={`Pay ${peso(quote.fiatAmount)} to ${code.merchantName}?`}
          message="Noir checks Gaian’s transaction before you sign: it can only pay this order."
          warning="Stellar payments are final. Check the merchant and amount before you sign."
          details={[
            { label: 'Merchant gets', value: peso(quote.fiatAmount) },
            { label: 'You send', value: source === 'USDC' ? `${exactAmount(need)} USDC` : xlmMax ? `At most ${exactAmount(xlmMax)} XLM for ${exactAmount(need)} USDC` : 'Getting the XLM price…' },
            { label: 'Rate', value: `1 USDC = ₱${Number(quote.exchangeRate).toFixed(2)}` },
            { label: 'Fees (Gaian + Noir)', value: `$${fees.toFixed(2)}` },
            { label: 'Network fee', value: `${toStellarAmount(BASE_FEE_XLM)} XLM` },
          ]}
          signLabel="Sign & pay"
          onSign={pay}
          onClose={() => setConfirm(false)}
          loading={paying}
        />
        <ProcessingOverlay
          visible={paying}
          title={`Paying ${peso(quote.fiatAmount)}`}
          subtitle={code.merchantName}
          steps={[{ label: 'Transaction checked and signed', state: 'done' }, { label: status, state: 'active' }, { label: 'Receipt', state: 'pending' }]}
        />
      </SafeAreaView>
    )
  }

  // Amount: fixed by a dynamic code, typed for a static one.
  const fixed = !!code.amount
  const amountNum = Number(amount) || 0
  return (
    <SafeAreaView style={styles.container}>{header}
      <ScrollView style={styles.flex} contentContainerStyle={styles.amountArea} alwaysBounceVertical={false} showsVerticalScrollIndicator={false}>
        <View style={styles.payee}>
          <Text style={styles.heroLabel}>Paying</Text>
          <Text style={styles.merchant}>{code.merchantName}</Text>
          {code.city ? <Text style={styles.heroSub}>{code.city}</Text> : null}
        </View>
        <AmountText value={amount} asset="PHP" />
        <Text style={styles.heroSub}>{fixed ? 'Amount set by the shop' : 'Enter ₱1 or more'}</Text>
        {error ? <View style={styles.stretch}><ErrorMessage message={error} variant="inline" /></View> : null}
      </ScrollView>
      {!fixed && <NumericKeypad value={amount} onChangeValue={(v) => { setError(null); if (/^\d{0,6}(\.\d{0,2})?$/.test(v)) setAmount(v) }} allowDecimal />}
      <View style={styles.footer}>
        <Button label="Continue" onPress={getQuote} disabled={amountNum < 1} fullWidth />
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  scrollPad: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.md },
  hero: { alignItems: 'center', gap: 4, paddingTop: Spacing.md, paddingBottom: Spacing.sm },
  heroLabel: { ...Type.subhead, alignSelf: 'stretch', color: Colors.labelSecondary, textAlign: 'center' },
  heroSub: { ...Type.subhead, alignSelf: 'stretch', color: Colors.labelSecondary, textAlign: 'center', fontVariant: ['tabular-nums'] },
  stretch: { alignSelf: 'stretch' },
  payee: { alignSelf: 'stretch', alignItems: 'center', gap: 2 },
  merchant: { ...Type.headline, alignSelf: 'stretch', textAlign: 'center' },
  amountArea: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: Layout.gutter, paddingVertical: Spacing.sm },
  firstGroup: { marginTop: Spacing.md },
  totalGroup: { marginTop: Spacing.sm },
  sectionGap: { marginTop: Layout.groupGap },
  note: { ...Type.footnote, marginTop: Spacing.sm, paddingHorizontal: Layout.gutter },
  errorWrap: { marginTop: Spacing.sm, paddingHorizontal: Layout.gutter },
  warn: { ...Type.footnote, color: Colors.warning, marginTop: Spacing.sm, paddingHorizontal: Layout.gutter },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
