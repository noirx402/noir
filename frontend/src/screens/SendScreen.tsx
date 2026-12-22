import { colorWithOpacity } from '@/constants/designTokens'
import { TokenIcon, type TokenIconAsset } from '@/components/TokenIcon'
import { useState, useCallback, useEffect, useMemo } from 'react'
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  ScrollView,
  useWindowDimensions,
} from 'react-native'
import * as Haptics from 'expo-haptics'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useGlobalSearchParams } from 'expo-router'
import { Colors, Spacing, FontSize, FontWeight, FontScaleCap, Fonts, Gradient, Layout, Type } from '@/constants/theme'
import { GroupedRow, GroupedSection } from '@/components/ui/List'
import { Button } from '@/components/Button'
import { NumericKeypad } from '@/components/NumericKeypad'
import { ErrorMessage } from '@/components/ErrorMessage'
import { SignSheet } from '@/components/popup/Popup'
import { Avatar } from '@/components/Avatar'
import { EmptyState } from '@/components/EmptyState'
import { KeyboardAwareScreen } from '@/components/KeyboardAwareScreen'
import { useAppStore } from '@/store/useAppStore'
import { knownAsset } from '@/domain/assets'
import { readCardHash, resolveCardRecipient } from '@/lib/cardTap'
import { nfcService } from '@/services/nfc'
import { sendXlm, sendToken } from '@/lib/sendPayment'
import { parsePaymentQr } from '@/lib/paymentQr'
import { Segmented } from '@/components/ui/Segmented'
import { walletService } from '@/services/wallet'
import { stellarService } from '@/services/stellar-service'
import {
  isValidStellarAddress,
  isValidMemoText,
  memoByteLength,
  spendableBalance,
  minimumBalance,
  toStellarAmount,
  BASE_FEE_XLM,
  MEMO_TEXT_MAX_BYTES,
} from '@/lib/stellarAccount'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { openReceipt } from '@/lib/receipt'
import { formatAmount } from '@/lib/txFormat'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ListRow } from '@/components/ui/List'
import { TapGlyph } from '@/components/brand/BrandGlyph'
import { ErrorState } from '@/components/ui/ErrorState'

export function SendScreen() {
  const router = useRouter()
  const params = useGlobalSearchParams()
  const { balance, devices, user, network } = useAppStore()
  const [amount, setAmount] = useState('')
  const [recipient, setRecipient] = useState('')
  const [recipientTouched, setRecipientTouched] = useState(false)
  const [note, setNote] = useState('')
  const [step, setStep] = useState<'amount' | 'recipient' | 'review'>('amount')
  const [showConfirm, setShowConfirm] = useState(false)
  const [sending, setSending] = useState(false)
  // What to send: 'native' (XLM) or "CODE:ISSUER" for a token this wallet holds.
  const [assetSel, setAssetSel] = useState<string>(typeof params?.asset === 'string' ? params.asset : 'native')
  const [pickAsset, setPickAsset] = useState(false)
  const token = assetSel === 'native' ? undefined : balance.tokens?.find((t) => `${t.code}:${t.issuer}` === assetSel)
  const code = token?.code ?? 'XLM'
  const [error, setError] = useState<string | null>(null)
  // Recipient picked by tapping their card: who it is, shown on Review.
  const [recipientMode, setRecipientMode] = useState<'address' | 'nfc' | 'qr'>('address')
  const [recipientLabel, setRecipientLabel] = useState<string | null>(null)
  const [nfcState, setNfcState] = useState<'idle' | 'scanning' | 'resolving'>('idle')
  /** Raw failure from the last submit — drives the full "Payment failed" state. */
  const [sendFailed, setSendFailed] = useState<string | null>(null)

  const handleChangeValue = useCallback((val: string) => {
    setError(null)
    setAmount(val)
  }, [])

  // A scanned QR: a bare address, or a payment request (SEP-0007) that may
  // also carry the amount and a memo. A request with an amount goes straight
  // to Review; otherwise the user still confirms the recipient.
  useEffect(() => {
    const raw = params?.scannedAddress as string | undefined
    if (!raw) return
    router.setParams({ scannedAddress: undefined })
    const req = parsePaymentQr(raw)
    if (!req) {
      setError('That QR code isn’t a Stellar address or payment request.')
      setStep('recipient')
      return
    }
    if (req.asset) {
      const held = balance.tokens?.find((t) => t.code === req.asset!.code && t.issuer === req.asset!.issuer)
      if (!held) {
        setError(`This request is for ${req.asset.code} (${req.asset.issuer.slice(0, 4)}…${req.asset.issuer.slice(-4)}), which isn’t in your wallet. Add the token first.`)
        setStep('amount')
        return
      }
      setAssetSel(`${held.code}:${held.issuer}`)
    } else {
      setAssetSel('native')
    }
    setError(null)
    setRecipientLabel(null)
    setRecipient(req.destination)
    setRecipientTouched(true)
    if (req.memo) setNote(req.memo)
    if (req.amount) setAmount(req.amount)
    setStep(req.amount || parseFloat(amount) > 0 ? 'review' : 'amount')
  }, [params?.scannedAddress])

  const amountNum = parseFloat(amount) || 0

  // The network holds back two base reserves plus one per subentry, and the fee
  // comes out on top. Checking against the raw balance is what made "send max"
  // fail on chain *after* the user had already confirmed.
  const xlmSpendable = useMemo(
    () => spendableBalance(balance.xlm, balance.subentryCount ?? 0),
    [balance.xlm, balance.subentryCount]
  )
  const reserve = minimumBalance(balance.subentryCount ?? 0)
  // A token payment still pays its fee in XLM.
  const noFeeXlm = balance.xlm - reserve < BASE_FEE_XLM
  const spendable = token ? Math.max(0, Number(token.balance) - Number(token.sellingLiabilities ?? 0)) : xlmSpendable
  const insufficientFunds = amountNum > spendable || (!!token && noFeeXlm)

  const trimmedRecipient = recipient.trim()
  const recipientValid = isValidStellarAddress(trimmedRecipient)
  const recipientError =
    recipientTouched && trimmedRecipient.length > 0 && !recipientValid
      ? 'That is not a valid Stellar address. It should start with G and be 56 characters.'
      : null

  const memoValid = isValidMemoText(note)
  const total = amountNum + BASE_FEE_XLM
  const totalText = token ? `${toStellarAmount(amountNum)} ${code} + ${toStellarAmount(BASE_FEE_XLM)} XLM fee` : `${toStellarAmount(total)} XLM`

  const handleContinue = () => {
    if (amountNum <= 0) {
      setError('Enter an amount greater than 0')
      return
    }
    if (insufficientFunds) {
      setError(token
        ? noFeeXlm ? `You need a little XLM (${toStellarAmount(BASE_FEE_XLM)}) for the network fee.` : `You have ${toStellarAmount(spendable)} ${code}.`
        : `You can send at most ${toStellarAmount(spendable)} XLM. ${toStellarAmount(reserve)} XLM stays locked as the account reserve, plus the network fee.`
      )
      return
    }
    setStep('recipient')
  }

  /**
   * Pay by tapping the recipient's card: read its UID, hash it the same way
   * linking does, and look up who owns it in device_registry. Your own card
   * resolves to its agent wallet (same as the "Your cards" list).
   */
  const handleTapRecipient = async () => {
    setError(null)
    setNfcState('scanning')
    try {
      const card = await readCardHash()
      if (!card) {
        setError(await nfcService.noCardMessage())
        return
      }
      setNfcState('resolving')
      if (!user?.stellarPublicKey) throw new Error('No wallet configured')
      const to = await resolveCardRecipient(card.hash, devices, user.stellarPublicKey)
      setRecipient(to.address)
      setRecipientLabel(to.label)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      setRecipientTouched(true)
      setStep('review')
    } catch (e: any) {
      setError(humanizeStellarError(e))
    } finally {
      setNfcState('idle')
    }
  }

  const handleSelectRecipient = (addr: string) => {
    setRecipientLabel(null)
    setRecipient(addr)
    setRecipientTouched(true)
    setStep('review')
  }

  const handleReview = () => {
    setRecipientTouched(true)
    if (!recipientValid) {
      setError('Enter a valid Stellar address before continuing.')
      return
    }
    setError(null)
    setStep('review')
  }

  const handleSend = async () => {
    setShowConfirm(false)
    setSending(true)
    setError(null)
    try {
      const label = recipientLabel ? `Sent · ${recipientLabel}` : `Sent · ${trimmedRecipient.slice(0, 4)}…${trimmedRecipient.slice(-4)}`
      let hash: string
      if (token) {
        // A clear message instead of Stellar's op_no_trust after signing.
        const accepts = await stellarService.acceptsToken(trimmedRecipient, token.code, token.issuer)
        if (accepts !== 'yes') {
          throw new Error(accepts === 'missing'
            ? 'That account doesn’t exist yet. Send it some XLM first.'
            : accepts === 'not_authorized'
              ? `The issuer hasn’t approved that account to hold ${code}.`
              : `That account hasn’t added ${code} yet, so it can’t receive it. Ask them to add the token first.`)
        }
        hash = await sendToken({ destination: trimmedRecipient, code: token.code, issuer: token.issuer, amount: toStellarAmount(amountNum), memo: note, label })
      } else {
        hash = await sendXlm({ destination: trimmedRecipient, amountXlm: amountNum, memo: note, label })
      }
      setShowConfirm(false)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      openReceipt(router, {
        title: `Sent ${code}`,
        amountCents: Math.round(amountNum * 100),
        assetCode: code as 'XLM',
        direction: 'out',
        status: 'confirmed',
        createdAt: new Date().toISOString(),
        counterpartyLabel: 'To',
        counterparty: trimmedRecipient,
        hash,
        note: note.trim() ? `Memo: ${note.trim()}` : undefined,
      })
    } catch (e: any) {
      setError(humanizeStellarError(e))
      setSendFailed(e?.message ? String(e.message) : String(e))
    } finally {
      setSending(false)
    }
  }

  // Two decimals, rounded down so it never shows more than can be sent; small
  // amounts keep full precision so a 0.004 USDC balance doesn't read as 0.
  // Max still sends the exact amount.
  const fmt = (n: number) => n >= 1
    ? (Math.floor(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })
    : n.toLocaleString('en-US', { maximumFractionDigits: 7 })
  const linked = devices.filter((d) => !!d.agentPublicKey)

  if (sendFailed) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="" onBackPress={() => router.back()} />
        <ErrorState
          icon="close-circle-outline"
          tone="danger"
          title="Payment failed"
          message={error ?? 'Stellar rejected the payment.'}
          details={sendFailed}
          primary={{ label: 'Edit payment', onPress: () => { setSendFailed(null); setError(null); setStep('review') } }}
          secondary={{ label: 'Done', onPress: () => router.back() }}
        >
          <GroupedSection style={styles.failRows}>
            <GroupedRow label="Amount" value={`${toStellarAmount(amountNum)} ${code}`} />
            <GroupedRow label="To" value={shortAddr(trimmedRecipient)} copy={trimmedRecipient} mono />
            <GroupedRow label="Sent" value={`Nothing — your ${code} is still in your wallet`} valueStyle={{ color: Colors.success }} />
          </GroupedSection>
        </ErrorState>
      </SafeAreaView>
    )
  }

  if (step === 'amount') {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Send" onBackPress={() => router.back()} />
        <View style={styles.amountArea}>
          <AssetChip code={code} asset={token ? { code: token.code, issuer: token.issuer } : 'native'} onPress={(balance.tokens?.length ?? 0) > 0 ? () => setPickAsset((v) => !v) : undefined} />
          {pickAsset && (
            <ScrollView style={styles.assetList} nestedScrollEnabled showsVerticalScrollIndicator={false}>
              {[{ id: 'native', label: 'XLM', asset: 'native' as TokenIconAsset, sub: `${fmt(xlmSpendable)} available` },
                ...(balance.tokens ?? []).map((t) => ({ id: `${t.code}:${t.issuer}`, label: t.code, asset: { code: t.code, issuer: t.issuer } as TokenIconAsset, sub: `${fmt(Number(t.balance))} · ${knownAsset(network, t)?.domain ?? `${t.issuer.slice(0, 4)}…${t.issuer.slice(-4)}`}` }))]
                .map((o, i) => (
                  <PressableScale key={o.id} style={[styles.assetOption, i > 0 && styles.assetOptionSep]} onPress={() => { setAssetSel(o.id); setPickAsset(false); setAmount(''); setError(null) }} accessibilityRole="button" accessibilityState={{ selected: o.id === assetSel }} accessibilityLabel={`Send ${o.label}`}>
                    <TokenIcon asset={o.asset} size={32} />
                    <View style={styles.assetOptionBody}>
                      <Text style={styles.assetOptionText} numberOfLines={1}>{o.label}</Text>
                      <Text style={styles.assetSub} numberOfLines={1}>{o.sub}</Text>
                    </View>
                    {o.id === assetSel ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : null}
                  </PressableScale>
                ))}
            </ScrollView>
          )}
          <AmountText value={amount} asset={code} />
          <View style={styles.availRow}>
            <Text style={styles.avail} numberOfLines={1} adjustsFontSizeToFit>Available {fmt(spendable)} {code}</Text>
            <PressableScale style={styles.maxPill} onPress={() => handleChangeValue(toStellarAmount(spendable))} disabled={spendable <= 0} accessibilityRole="button" accessibilityLabel="Send the maximum">
              <Text style={styles.maxText}>Max</Text>
            </PressableScale>
          </View>
          <Text style={styles.reserve}>{token ? `Network fee ${toStellarAmount(BASE_FEE_XLM)} XLM` : `${toStellarAmount(reserve)} XLM stays reserved by Stellar`}</Text>
          {error ? <ErrorMessage message={error} variant="inline" /> : insufficientFunds ? <Text style={styles.warn}>More than you can send</Text> : null}
        </View>
        <NumericKeypad value={amount} onChangeValue={handleChangeValue} allowDecimal />
        <View style={styles.footer}>
          <Button label="Continue" onPress={handleContinue} disabled={amountNum <= 0 || insufficientFunds} fullWidth />
        </View>
      </SafeAreaView>
    )
  }

  if (step === 'recipient') {
    return (
      <KeyboardAwareScreen scroll contentContainerStyle={styles.scrollContent} style={styles.container}>
        <ScreenHeader title="Send to" onBackPress={() => setStep('amount')} />
        <View style={styles.pad}>
          <Text style={styles.sending}>Sending <Text style={styles.sendingAmt}>{formatAmount(Math.round(amountNum * 100))} {code}</Text></Text>
          <Segmented
            value={recipientMode}
            onChange={(m) => { setError(null); setRecipientMode(m) }}
            options={[{ value: 'address', label: 'Address' }, { value: 'nfc', label: 'NFC tap' }, { value: 'qr', label: 'QR' }]}
            style={styles.segment}
          />
          {recipientMode === 'qr' ? (
            <>
              <View style={styles.nfcStage}>
                <Ionicons name="qr-code-outline" size={44} color={Colors.gold} />
                <Text style={styles.nfcPrompt}>Scan the recipient’s address or payment-request QR. If it asks for an amount, that amount is used. You’ll review before anything is sent.</Text>
              </View>
              {error ? <ErrorMessage message={error} variant="inline" /> : null}
            </>
          ) : recipientMode === 'nfc' ? (
            <>
              <View style={styles.nfcStage}>
                <TapGlyph size={44} color={Colors.gold} />
                <Text style={styles.nfcPrompt}>Hold the recipient’s Noir card to the back of your phone. You’ll review before anything is sent.</Text>
              </View>
              {error ? <ErrorMessage message={error} variant="inline" /> : null}
            </>
          ) : (
          <>
          <View style={[styles.field, recipientError && styles.fieldError]}>
            <Text style={styles.fieldLabel}>To</Text>
            <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
              style={styles.addressInput}
              value={recipient}
              onChangeText={(text) => { setError(null); setRecipientLabel(null); setRecipient(text) }}
              onBlur={() => setRecipientTouched(true)}
              placeholder="Stellar address"
              placeholderTextColor={Colors.labelTertiary}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Recipient Stellar address"
            />
            <PressableScale onPress={() => router.push('/scan-qr')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Scan a QR code">
              <Ionicons name="scan-outline" size={22} color={Colors.gold} />
            </PressableScale>
          </View>
          {recipientError ? <ErrorMessage message={recipientError} variant="inline" /> : null}
          {error ? <ErrorMessage message={error} variant="inline" /> : null}

          {linked.length > 0 && (
            <>
              <Text style={styles.groupHeader} accessibilityRole="header">Your cards</Text>
              <View style={styles.cardGroup}>
                {linked.map((d, i) => (
                  <ListRow
                    key={d.id}
                    iconNode={<TapGlyph size={22} color={Colors.gold} />}
                    title={d.label}
                    subtitle={`${d.agentPublicKey?.slice(0, 8)}…${d.agentPublicKey?.slice(-6)}`}
                    subtitleMono
                    chevron
                    last={i === linked.length - 1}
                    onPress={() => d.agentPublicKey && handleSelectRecipient(d.agentPublicKey)}
                    accessibilityLabel={`Send to ${d.label}`}
                    style={styles.cardRow}
                  />
                ))}
              </View>
            </>
          )}
          </>
          )}
        </View>
        <View style={styles.flexSpacer} />
        <View style={styles.footer}>
          {recipientMode === 'qr' ? (
            <Button label="Scan QR code" icon="scan-outline" onPress={() => router.push('/scan-qr')} fullWidth />
          ) : recipientMode === 'nfc' ? (
            <Button label="Tap card to pay" icon="wifi-outline" onPress={handleTapRecipient} fullWidth />
          ) : (
            <Button label="Review" onPress={handleReview} disabled={!recipientValid} fullWidth />
          )}
        </View>

        <ProcessingOverlay
          visible={nfcState !== 'idle'}
          variant={nfcState === 'scanning' ? 'nfc' : 'verify'}
          title={nfcState === 'scanning' ? 'Hold their card to your phone' : 'Finding the card’s owner'}
          subtitle={`Sending ${formatAmount(Math.round(amountNum * 100))} ${code}`}
          steps={[
            { label: nfcState === 'scanning' ? 'Waiting for card' : 'Card detected', state: nfcState === 'scanning' ? 'active' : 'done' },
            { label: 'Looking up the owner on Stellar', state: nfcState === 'resolving' ? 'active' : 'pending' },
            { label: 'Review payment', state: 'pending' },
          ]}
          footnote="Nothing is sent until you confirm on the next screen."
        />
      </KeyboardAwareScreen>
    )
  }

  return (
    <KeyboardAwareScreen scroll contentContainerStyle={styles.scrollContent} style={styles.container}>
      <ScreenHeader title="Review" onBackPress={() => setStep('recipient')} />
      <View style={styles.pad}>
        <View style={styles.reviewHero}>
          <Text style={styles.reviewLabel}>You’re sending</Text>
          <AmountText value={toStellarAmount(amountNum)} size={52} asset={code} />
        </View>
        <GroupedSection style={styles.firstGroup}>
          {recipientLabel ? <GroupedRow label="To" value={recipientLabel} /> : null}
          <GroupedRow label={recipientLabel ? 'Address' : 'To'} value={shortAddr(trimmedRecipient)} copy={trimmedRecipient} mono />
          {token ? <GroupedRow label="Token issuer" value={shortAddr(token.issuer)} copy={token.issuer} mono /> : null}
          <GroupedRow label="Network fee" value={`${toStellarAmount(BASE_FEE_XLM)} XLM`} />
        </GroupedSection>
        <GroupedSection style={styles.totalGroup}>
          <GroupedRow label="Total" value={totalText} emphasis />
        </GroupedSection>
        <GroupedSection header="Note" footer="Optional. Sent as a Stellar memo, which anyone can read.">
          <View style={[styles.noteField, !memoValid && styles.fieldError]}>
            <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
              style={styles.noteInput}
              value={note}
              onChangeText={setNote}
              placeholder="Add a note"
              placeholderTextColor={Colors.labelTertiary}
              accessibilityLabel="Transaction note, sent as a public Stellar memo"
            />
            <Text style={[styles.noteCount, !memoValid && styles.noteCountError]}>{memoByteLength(note)}/{MEMO_TEXT_MAX_BYTES}</Text>
          </View>
        </GroupedSection>
        {error ? <ErrorMessage message={error} variant="card" onRetry={() => setError(null)} /> : null}
      </View>
      <View style={styles.flexSpacer} />
      <View style={styles.footer}>
        <Button label="Confirm & send" icon="finger-print-outline" onPress={() => setShowConfirm(true)} disabled={!memoValid || !recipientValid || amountNum <= 0} fullWidth />
      </View>

      <SignSheet
        visible={showConfirm}
        title={`Send ${toStellarAmount(amountNum)} ${code}?`}
        warning="Stellar payments are final. Check the address — a payment can’t be reversed."
        details={[
          ...(recipientLabel ? [{ label: 'To', value: recipientLabel }] : []),
          { label: recipientLabel ? 'Address' : 'To', value: `${trimmedRecipient.slice(0, 6)}…${trimmedRecipient.slice(-6)}`, mono: true },
          { label: 'Network fee', value: `${toStellarAmount(BASE_FEE_XLM)} XLM` },
          ...(token ? [{ label: 'Token issuer', value: `${token.issuer.slice(0, 6)}…${token.issuer.slice(-6)}`, mono: true }] : []),
          { label: 'Total', value: totalText, emphasis: true },
        ]}
        signLabel="Sign & send"
        onSign={handleSend}
        onClose={() => setShowConfirm(false)}
        loading={sending}
      />

      <ProcessingOverlay
        visible={sending}
        title={`Sending ${formatAmount(Math.round(amountNum * 100))} ${code}`}
        subtitle={`to ${trimmedRecipient.slice(0, 5)}…${trimmedRecipient.slice(-5)}`}
        steps={[
          { label: 'Signed with your wallet', state: 'done' },
          { label: 'Submitting to Stellar', state: 'active' },
          { label: 'Receipt', state: 'pending' },
        ]}
      />
    </KeyboardAwareScreen>
  )
}

/** Asset chip shown above amounts; tappable to switch asset when onPress is set. */
export function AssetChip({ code = 'XLM', asset, onPress }: { code?: string; asset?: TokenIconAsset; onPress?: () => void }) {
  const inner = (
    <>
      <TokenIcon asset={asset ?? (code === 'XLM' ? 'native' : { code })} size={24} />
      <Text style={styles.assetText}>{code}</Text>
      {onPress ? <Ionicons name="chevron-down" size={14} color={Colors.labelSecondary} /> : null}
    </>
  )
  return onPress
    ? <PressableScale style={styles.assetChip} onPress={onPress} accessibilityRole="button" accessibilityLabel={`Asset: ${code}. Change`}>{inner}</PressableScale>
    : <View style={styles.assetChip}>{inner}</View>
}

/**
 * Font size for a big amount so it fits one line: steps down with the number
 * of characters, from `size` to a 28dp floor. Estimates a tabular digit at
 * ~0.58em (system font, light) against the room left beside the asset code, so a 7-decimal
 * amount on a 360dp phone at 1.3× text shrinks instead of being clipped.
 * `adjustsFontSizeToFit` stays on as the safety net.
 */
export function fitAmountSize(text: string, size: number, room: number, fontScale = 1): number {
  const chars = Math.max(1, text.length)
  const scale = Math.min(fontScale, FontScaleCap.display)
  const fit = Math.floor(room / (chars * 0.58 * scale))
  return Math.max(28, Math.min(size, fit))
}

/** Apple Cash-style amount: very large, light, tabular, auto-shrinking; unit beside it in secondary label. */
export function AmountText({ value, size = 64, asset = 'XLM' }: { value: string; size?: number; asset?: string }) {
  const { width, fontScale } = useWindowDimensions()
  const shown = value || '0'
  // 16dp margins each side, the unit (~13dp a letter at 22pt) and the 6dp gap.
  const room = width - 2 * Layout.gutter - asset.length * 13 * Math.min(fontScale, FontScaleCap.display) - 6
  const fontSize = fitAmountSize(shown, size, room, fontScale)
  return (
    <View style={styles.amountRow} accessible accessibilityLabel={`${shown} ${asset}`}>
      <Text
        style={[styles.amountBig, { fontSize, lineHeight: Math.round(fontSize * 1.15) }, !value && styles.amountEmpty]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.5}
        maxFontSizeMultiplier={FontScaleCap.display}
      >
        {shown}
      </Text>
      <Text style={styles.amountAsset} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.display}>{asset}</Text>
    </View>
  )
}

/** G…-address shortened in the middle for display (the full value is copied). */
export function shortAddr(a: string, head = 6, tail = 6) {
  return a.length > head + tail + 1 ? `${a.slice(0, head)}…${a.slice(-tail)}` : a
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  scrollContent: { flexGrow: 1, paddingBottom: Spacing.sm },
  pad: { paddingHorizontal: Layout.gutter },
  flexSpacer: { flex: 1 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },

  // Amount entry (Apple Cash): chip, big number, one caption line, keypad, button.
  amountArea: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: Layout.gutter, minHeight: 0 },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: 6, maxWidth: '100%' },
  amountBig: { fontWeight: '300', color: Colors.white, letterSpacing: -1, fontVariant: ['tabular-nums'], flexShrink: 1 },
  amountEmpty: { color: Colors.labelTertiary },
  amountAsset: { ...Type.title2, fontFamily: Fonts.displayRg, flexShrink: 0, color: Colors.labelSecondary },
  availRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, maxWidth: '100%' },
  avail: { ...Type.subhead, flexShrink: 1, color: Colors.labelSecondary, fontVariant: ['tabular-nums'] },
  maxPill: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 16, backgroundColor: Colors.groupedBg },
  maxText: { ...Type.subhead, fontWeight: '600', color: Colors.gold },
  reserve: { ...Type.footnote, color: Colors.labelTertiary, textAlign: 'center' },
  warn: { ...Type.footnote, color: Colors.warning, textAlign: 'center' },

  assetChip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingLeft: 6, paddingRight: 12, borderRadius: 18, backgroundColor: Colors.groupedBg },
  assetText: { ...Type.subhead, fontWeight: '600', color: Colors.white },
  // Picker: an inset-grouped list, capped so the keypad never leaves the screen.
  assetList: { alignSelf: 'stretch', flexGrow: 0, maxHeight: 176, borderRadius: Layout.groupRadius, backgroundColor: Colors.groupedBg },
  assetOption: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: Layout.rowHeightCompact, paddingHorizontal: Layout.gutter, paddingVertical: 8 },
  assetOptionSep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.separator, marginLeft: Layout.gutter, paddingLeft: 0 },
  assetOptionBody: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  assetOptionText: { ...Type.body, color: Colors.white },
  assetSub: { ...Type.footnote, flexShrink: 1, color: Colors.labelSecondary, textAlign: 'right' },

  // Recipient
  segment: { marginTop: Spacing.sm },
  nfcStage: { alignItems: 'center', gap: Spacing.md, paddingTop: 40, paddingHorizontal: Spacing.lg },
  nfcPrompt: { ...Type.subhead, color: Colors.labelSecondary, textAlign: 'center' },
  sending: { ...Type.subhead, color: Colors.labelSecondary, textAlign: 'center', paddingVertical: Spacing.sm },
  sendingAmt: { color: Colors.white, fontWeight: '600', fontVariant: ['tabular-nums'] },
  field: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: Layout.rowHeightCompact + 4, paddingHorizontal: Layout.gutter, borderRadius: Layout.groupRadius, backgroundColor: Colors.groupedBg, marginTop: Spacing.md },
  fieldError: { borderWidth: 1, borderColor: Colors.danger },
  fieldLabel: { ...Type.body, color: Colors.labelSecondary },
  addressInput: { flex: 1, fontSize: 15, color: Colors.white, fontFamily: Fonts.mono, paddingVertical: 10 },
  groupHeader: { ...Type.footnote, color: Colors.labelSecondary, paddingHorizontal: Layout.gutter, paddingTop: 24, paddingBottom: 6 },
  cardGroup: { borderRadius: Layout.groupRadius, backgroundColor: Colors.groupedBg, overflow: 'hidden' },
  cardRow: { paddingHorizontal: Layout.gutter, minHeight: 56 },

  // Review
  reviewHero: { alignItems: 'center', gap: 4, paddingTop: Spacing.md, paddingBottom: Spacing.sm },
  reviewLabel: { ...Type.subhead, color: Colors.labelSecondary },
  firstGroup: { marginTop: Spacing.md },
  totalGroup: { marginTop: Spacing.sm },
  noteField: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: Layout.rowHeightCompact, paddingHorizontal: Layout.gutter },
  noteInput: { ...Type.body, flex: 1, color: Colors.white, paddingVertical: 10 },
  noteCount: { ...Type.footnote, color: Colors.labelTertiary, fontVariant: ['tabular-nums'] },
  noteCountError: { color: Colors.danger },
  failRows: { alignSelf: 'stretch', marginTop: Spacing.md },
})
