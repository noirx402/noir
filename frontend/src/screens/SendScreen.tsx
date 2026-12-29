import { TokenIcon, type TokenIconAsset } from '@/components/TokenIcon'
import { useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  ScrollView,
  useWindowDimensions,
} from 'react-native'
import * as Haptics from 'expo-haptics'
import * as Clipboard from 'expo-clipboard'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useGlobalSearchParams } from 'expo-router'
import { Colors, Spacing, FontScaleCap, Fonts, Layout, Type } from '@/constants/theme'
import { GroupedRow, GroupedSection, ListControl, ListRow } from '@/components/ui/List'
import { Button } from '@/components/Button'
import { NumericKeypad } from '@/components/NumericKeypad'
import { ErrorMessage } from '@/components/ErrorMessage'
import { SignSheet, PopupWarning } from '@/components/popup/Popup'
import { KeyboardAwareScreen } from '@/components/KeyboardAwareScreen'
import { useAppStore } from '@/store/useAppStore'
import { walletService, type WalletListItem } from '@/services/wallet'
import { recentRecipients } from '@/lib/txFormat'
import { shortWhen } from '@/components/ui/format'
import { knownAsset } from '@/domain/assets'
import { readCardHash, resolveCardRecipient } from '@/lib/cardTap'
import { nfcService } from '@/services/nfc'
import { sendXlm, sendToken } from '@/lib/sendPayment'
import { readPaymentQr, memoTypeLabel, type PaymentMemoType } from '@/lib/paymentQr'
import { useBackTo } from '@/hooks/useBackTo'
import { formatListAmount } from '@/components/ui/format'
import { stellarService } from '@/services/stellar-service'
import {
  isValidRecipient,
  isContractAddress,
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
import { ScreenHeader } from '@/components/ScreenHeader'
import { TapGlyph } from '@/components/brand/BrandGlyph'
import { ErrorState } from '@/components/ui/ErrorState'


/** Fee budget for paying a contract account until the simulated fee arrives. Soroban transfers usually cost well under this. */
const CONTRACT_FEE_ALLOWANCE_XLM = 0.05

export function SendScreen() {
  const router = useRouter()
  const params = useGlobalSearchParams()
  const { balance, devices, user, network, transactions } = useAppStore()
  const [amount, setAmount] = useState('')
  const [recipient, setRecipient] = useState('')
  const [recipientTouched, setRecipientTouched] = useState(false)
  const [note, setNote] = useState('')
  // A memo from a payment-request QR that isn't text (an exchange's memo ID or
  // hash). It is sent exactly as scanned and can't be edited, only cleared by
  // choosing another recipient.
  const [qrMemo, setQrMemo] = useState<{ value: string; type: PaymentMemoType } | null>(null)
  // Who first, then how much, then review (a request QR with an amount skips the amount).
  const [step, setStep] = useState<'who' | 'amount' | 'review'>('who')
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
  /** Submitted, but Stellar never answered: it may still go through (lib/sendPayment). */
  const [unconfirmed, setUnconfirmed] = useState(false)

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
    const read = readPaymentQr(raw, { networkPassphrase: stellarService.passphrase })
    if ('error' in read) {
      // Refused: nothing from the code is used. Stay put, or ask for an amount
      // first, so the screen never says "Sending 0 XLM".
      setError(read.error)
      setStep('who')
      return
    }
    const req = read.request
    if (req.asset) {
      const held = balance.tokens?.find((t) => t.code === req.asset!.code && t.issuer === req.asset!.issuer)
      if (!held) {
        setError(`This request is for ${req.asset.code} (${req.asset.issuer.slice(0, 4)}…${req.asset.issuer.slice(-4)}), which isn’t in your wallet. Add the token first.`)
        setStep('who')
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
    setQrMemo(req.memo && req.memoType ? { value: req.memo, type: req.memoType } : null)
    if (req.memo && !req.memoType) setNote(req.memo)
    else if (req.memoType) setNote('')
    if (req.amount) setAmount(req.amount)
    setStep(req.amount ? 'review' : 'amount')
  }, [params?.scannedAddress])

  const noteScroll = useRef<ScrollView>(null)
  const amountNum = parseFloat(amount) || 0
  /** The exact amount, as signed: every decimal, grouped thousands. */
  const amountText = `${exactAmount(amountNum)} ${code}`

  // The network holds back two base reserves plus one per subentry, and the fee
  // comes out on top. Checking against the raw balance is what made "send max"
  // fail on chain *after* the user had already confirmed.
  const trimmedRecipient = recipient.trim()
  // Paying a contract account (C...: a smart, passkey or post-quantum wallet)
  // goes through the token's contract, a Soroban call with a resource fee on
  // top of the base fee. Until the quote arrives, budget a safe allowance.
  const toContract = isContractAddress(trimmedRecipient)
  const [contractFee, setContractFee] = useState<number | null>(null)
  useEffect(() => {
    if (!toContract) { setContractFee(null); return }
    setNote('') // a contract account takes no memo, and the note field is hidden for it
    if (step !== 'review' || !user?.stellarPublicKey || amountNum <= 0) return
    let live = true
    stellarService.contractTransferFeeXlm({
      source: user.stellarPublicKey, destination: trimmedRecipient, amount: toStellarAmount(amountNum),
      assetCode: token?.code, assetIssuer: token?.issuer,
    }).then((fee) => { if (live) setContractFee(fee) })
    return () => { live = false }
  }, [toContract, step, trimmedRecipient, amountNum, token?.code, token?.issuer, user?.stellarPublicKey])
  const feeXlm = toContract ? contractFee ?? CONTRACT_FEE_ALLOWANCE_XLM : BASE_FEE_XLM
  const feeText = toContract && contractFee == null ? `up to ${toStellarAmount(CONTRACT_FEE_ALLOWANCE_XLM)} XLM` : `${toStellarAmount(feeXlm)} XLM`
  const xlmSpendable = useMemo(
    () => spendableBalance(balance.xlm, balance.subentryCount ?? 0, feeXlm),
    [balance.xlm, balance.subentryCount, feeXlm]
  )
  const reserve = minimumBalance(balance.subentryCount ?? 0)
  // A token payment still pays its fee in XLM.
  const noFeeXlm = balance.xlm - reserve < feeXlm
  const spendable = token ? Math.max(0, Number(token.balance) - Number(token.sellingLiabilities ?? 0)) : xlmSpendable
  const insufficientFunds = amountNum > spendable || (!!token && noFeeXlm)

  const ownAddress = !!user?.stellarPublicKey && trimmedRecipient === user.stellarPublicKey
  const recipientValid = isValidRecipient(trimmedRecipient) && !ownAddress
  // Say why as soon as a full-length address is wrong, not only after the field loses focus.
  const recipientError =
    ownAddress
      ? 'That’s your own address. Sending to yourself only costs a fee. Choose another recipient.'
      : (recipientTouched || trimmedRecipient.length >= 56) && trimmedRecipient.length > 0 && !recipientValid
        ? 'That is not a valid Stellar address. It should start with G (an account) or C (a smart wallet) and be 56 characters.'
        : null
  // Paying a token back to its issuer destroys it: the issuer doesn't hold its own token.
  const toIssuer = !!token && trimmedRecipient === token.issuer
  const issuerWarning = toIssuer ? `This address is the issuer of ${code}. Sending ${code} to its issuer burns it: it leaves circulation and you won’t get it back.` : null

  // Contract accounts don't read memos; a payment to one carries none.
  const memoValid = toContract ? !qrMemo && !note.trim() : !!qrMemo || isValidMemoText(note)
  /** What goes in the memo field: the scanned non-text memo, or the typed note. */
  const memoValue = qrMemo ? qrMemo.value : note
  const total = amountNum + feeXlm
  const totalText = token ? `${amountText} + ${feeText} fee` : toContract && contractFee == null ? `${amountText} + fee` : `${exactAmount(total)} XLM`
  /** Why this amount can't be sent, and what to do about it. */
  const limitText = !insufficientFunds ? null
    : token
      ? noFeeXlm
        ? `You need a little XLM (${feeText}) for the network fee. Add XLM first.`
        : `You have ${exactAmount(spendable)} ${code}. Enter a smaller amount.`
      : `You can send up to ${exactAmount(spendable)} XLM. The rest covers the reserve and the network fee.`

  const handleContinue = () => {
    if (amountNum <= 0) {
      setError('Enter an amount greater than 0')
      return
    }
    if (insufficientFunds) {
      setError(limitText)
      return
    }
    setError(null)
    setStep('review')
  }

  /**
   * Pay by tapping the recipient's card: read its UID, hash it the same way
   * linking does, and look up who owns it in device_registry. Your own card
   * is refused: it is topped up instead (the "Your cards" list).
   */
  const nfcCancelled = useRef(false)
  const cancelNfc = () => { nfcCancelled.current = true; void nfcService.cancelRead(); setNfcState('idle') }

  const handleTapRecipient = async () => {
    setError(null)
    nfcCancelled.current = false
    setNfcState('scanning')
    try {
      const card = await readCardHash()
      if (nfcCancelled.current) return
      if (!card) {
        setError(await nfcService.noCardMessage())
        return
      }
      setNfcState('resolving')
      if (!user?.stellarPublicKey) throw new Error('No wallet configured')
      const to = await resolveCardRecipient(card.hash, devices, user.stellarPublicKey)
      setRecipient(to.address)
      setRecipientLabel(to.label)
      setQrMemo(null)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      setRecipientTouched(true)
      setStep('amount')
    } catch (e: any) {
      setError(humanizeStellarError(e))
    } finally {
      setNfcState('idle')
    }
  }

  const handleSelectRecipient = (addr: string) => {
    setRecipientLabel(null)
    setQrMemo(null)
    setRecipient(addr)
    setRecipientTouched(true)
    setError(null)
    setStep('amount')
  }

  const handleRecipientContinue = () => {
    setRecipientTouched(true)
    if (!recipientValid) {
      setError(ownAddress ? null : 'Enter a valid Stellar address before continuing.')
      return
    }
    setError(null)
    setStep('amount')
  }

  const pasteAddress = async () => {
    const text = (await Clipboard.getStringAsync().catch(() => '')).trim().replace(/[\r\n]/g, '')
    if (!text) { setError('Nothing to paste. Copy their Stellar address first.'); return }
    // A payment-request link goes through the same checks as a scanned one.
    if (text.startsWith('web+stellar:')) { router.setParams({ scannedAddress: text }); return }
    setError(null); setRecipientLabel(null); setQrMemo(null)
    setRecipient(text)
    setRecipientTouched(true)
  }

  // Most sends repeat: people paid before, and this wallet's other accounts.
  const recents = useMemo(() => recentRecipients(transactions, user?.stellarPublicKey), [transactions, user?.stellarPublicKey])
  const [otherAccounts, setOtherAccounts] = useState<WalletListItem[]>([])
  useEffect(() => {
    walletService.getWalletList()
      .then((list) => setOtherAccounts(list.filter((w) => w.stellarPublic !== user?.stellarPublicKey)))
      .catch(() => setOtherAccounts([]))
  }, [user?.stellarPublicKey])

  const handleSend = async () => {
    if (!recipientValid) return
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
        hash = await sendToken({ destination: trimmedRecipient, code: token.code, issuer: token.issuer, amount: toStellarAmount(amountNum), memo: memoValue, memoType: qrMemo?.type, label })
      } else {
        hash = await sendXlm({ destination: trimmedRecipient, amountXlm: amountNum, memo: memoValue, memoType: qrMemo?.type, label })
      }
      setShowConfirm(false)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      openReceipt(router, {
        title: `Sent ${code}`,
        // Not rounded to cents: the receipt shows every decimal that was sent.
        amountCents: amountNum * 100,
        assetCode: code as 'XLM',
        direction: 'out',
        status: 'confirmed',
        createdAt: new Date().toISOString(),
        counterpartyLabel: 'To',
        counterparty: trimmedRecipient,
        hash,
        note: qrMemo ? `${memoTypeLabel(qrMemo.type)}: ${qrMemo.value}` : note.trim() ? `Memo: ${note.trim()}` : undefined,
      })
    } catch (e: any) {
      setError(humanizeStellarError(e))
      setUnconfirmed(!!e?.unconfirmedHash)
      setSendFailed(e?.message ? String(e.message) : String(e))
    } finally {
      setSending(false)
    }
  }

  const fmt = formatAvailable
  const linked = devices.filter((d) => !!d.agentPublicKey)

  const editPayment = () => { setSendFailed(null); setError(null); setStep('review') }

  // The phone's Back steps back inside Send (Review → recipient → amount)
  // instead of dropping the payment.
  useBackTo(!sendFailed && step !== 'who', () => setStep((s) => (s === 'review' ? 'amount' : 'who')))

  if (sendFailed) {
    // No answer is not a refusal: the payment may still settle, so never say
    // the money stayed put, and don't lead with sending again.
    const unknown = unconfirmed
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="" onBackPress={() => router.back()} />
        <ErrorState
          icon={unknown ? 'time-outline' : 'close-circle-outline'}
          tone={unknown ? 'warning' : 'danger'}
          title={unknown ? 'Payment not confirmed' : 'Payment failed'}
          message={unknown
            ? 'Stellar didn’t answer in time, so this payment may still go through. Check your balance and Activity before you send again.'
            : error ?? 'Stellar rejected the payment.'}
          details={sendFailed}
          primary={unknown ? { label: 'Done', onPress: () => router.back() } : { label: 'Edit payment', onPress: editPayment }}
          secondary={unknown ? { label: 'Edit payment', onPress: editPayment } : { label: 'Done', onPress: () => router.back() }}
        >
          <GroupedSection style={styles.failRows}>
            <GroupedRow label="Amount" value={amountText} />
            <FullAddress label="To" address={trimmedRecipient} />
            {unknown
              ? <GroupedRow label="Sent" value="Not known yet" valueStyle={{ color: Colors.warning }} />
              : <GroupedRow label="Sent" value={`Nothing. Your ${code} is still in your wallet.`} />}
          </GroupedSection>
        </ErrorState>
      </SafeAreaView>
    )
  }

  if (step === 'amount') {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Send" onBackPress={() => setStep('who')} />
        <ScrollView style={styles.flex} contentContainerStyle={styles.amountArea} alwaysBounceVertical={false} showsVerticalScrollIndicator={false}>
          <PressableScale style={styles.toPill} onPress={() => setStep('who')} accessibilityRole="button" accessibilityLabel={`To ${recipientLabel ?? trimmedRecipient}. Change recipient`}>
            <View style={styles.toAvatar}>
              {recipientLabel ? <TapGlyph size={14} color={Colors.goldText} /> : <Ionicons name="person-outline" size={14} color={Colors.goldText} />}
            </View>
            <Text style={styles.toName} numberOfLines={1}>To {recipientLabel ?? shortAddr(trimmedRecipient, 4, 4)}</Text>
            {recipientLabel ? <Text style={styles.toAddr} numberOfLines={1}>{shortAddr(trimmedRecipient, 4, 4)}</Text> : null}
          </PressableScale>
          <AssetChip code={code} asset={token ? { code: token.code, issuer: token.issuer } : 'native'} onPress={(balance.tokens?.length ?? 0) > 0 ? () => setPickAsset((v) => !v) : undefined} />
          {pickAsset ? (
            <GroupedSection first style={styles.stretch}>
              {[{ id: 'native', label: 'XLM', asset: 'native' as TokenIconAsset, sub: `${fmt(xlmSpendable)} available` },
                ...(balance.tokens ?? []).map((t) => ({ id: `${t.code}:${t.issuer}`, label: t.code, asset: { code: t.code, issuer: t.issuer } as TokenIconAsset, sub: `${fmt(Number(t.balance))} · ${knownAsset(network, t)?.domain ?? shortAddr(t.issuer, 4, 4)}` }))]
                .map((o) => (
                  <ListRow
                    key={o.id}
                    iconNode={<TokenIcon asset={o.asset} size={30} />}
                    title={o.label}
                    subtitle={o.sub}
                    right={o.id === assetSel ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : undefined}
                    onPress={() => { setAssetSel(o.id); setPickAsset(false); setAmount(''); setError(null) }}
                    accessibilityLabel={`Send ${o.label}, ${o.sub}${o.id === assetSel ? ', selected' : ''}`}
                  />
                ))}
            </GroupedSection>
          ) : (
            <>
              <AmountText value={amount} asset={code} />
              <View style={styles.availRow}>
                <Text style={styles.avail} numberOfLines={1} adjustsFontSizeToFit>Available {fmt(spendable)} {code}</Text>
                <PressableScale style={styles.maxPill} onPress={() => handleChangeValue(toStellarAmount(spendable))} disabled={spendable <= 0} accessibilityRole="button" accessibilityLabel="Send the maximum">
                  <Text style={styles.maxText}>Max</Text>
                </PressableScale>
              </View>
              <Text style={styles.reserve}>{token || toContract ? `Network fee ${feeText}` : `${toStellarAmount(reserve)} XLM stays reserved by Stellar`}</Text>
              {error ? <View style={styles.stretch}><ErrorMessage message={error} variant="inline" /></View> : limitText ? <Text style={styles.warn} accessibilityLiveRegion="polite">{limitText}</Text> : null}
            </>
          )}
        </ScrollView>
        <NumericKeypad value={amount} onChangeValue={(v) => { setPickAsset(false); handleChangeValue(v) }} allowDecimal />
        <View style={styles.footer}>
          <Button label="Review" onPress={handleContinue} disabled={amountNum <= 0 || insufficientFunds} fullWidth />
        </View>
      </SafeAreaView>
    )
  }

  if (step === 'who') {
    return (
      <KeyboardAwareScreen style={styles.container}>
        <ScreenHeader title="Send" onBackPress={() => router.back()} />
        <ScrollView style={styles.flex} contentContainerStyle={styles.pad} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <View style={[styles.field, recipientError && styles.fieldError]}>
            <Ionicons name="search" size={18} color={Colors.labelTertiary} />
            <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
              style={styles.addressInput}
              value={recipient}
              // Wraps so the whole address can be checked; a pasted line break is dropped.
              multiline
              scrollEnabled={false}
              submitBehavior="blurAndSubmit"
              onChangeText={(text) => { setError(null); setRecipientLabel(null); setQrMemo(null); setRecipient(text.replace(/[\r\n]/g, '')) }}
              onBlur={() => setRecipientTouched(true)}
              onSubmitEditing={() => { if (recipientValid) handleRecipientContinue() }}
              placeholder="Stellar address (G…)"
              placeholderTextColor={Colors.labelTertiary}
              autoCapitalize="characters"
              autoCorrect={false}
              accessibilityLabel="Recipient Stellar address"
            />
            {recipient ? (
              <PressableScale style={styles.clear} onPress={() => { setRecipient(''); setRecipientTouched(false); setRecipientLabel(null); setQrMemo(null); setError(null) }} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear address">
                <Ionicons name="close-circle" size={20} color={Colors.labelTertiary} />
              </PressableScale>
            ) : (
              <PressableScale style={styles.pastePill} onPress={pasteAddress} accessibilityRole="button" accessibilityLabel="Paste address">
                <Text style={styles.pasteText}>Paste</Text>
              </PressableScale>
            )}
          </View>
          {recipientError ? <ErrorMessage message={recipientError} variant="inline" /> : null}
          {error ? <ErrorMessage message={error} variant="inline" /> : null}

          <View style={styles.ways}>
            <WayTile
              icon={<Ionicons name="scan-outline" size={22} color={Colors.goldText} />}
              title="Scan QR"
              subtitle="Address, request or QR Ph"
              onPress={() => router.push('/scan-qr')}
            />
            <WayTile
              icon={<TapGlyph size={22} color={Colors.goldText} />}
              title="Tap a card"
              subtitle="Hold a Noir card to your phone"
              onPress={handleTapRecipient}
            />
          </View>

          {recents.length > 0 && (
            <GroupedSection header="Recent">
              {recents.map((r, i) => (
                <ListRow
                  key={r.address}
                  icon="person-outline"
                  title={shortAddr(r.address, 4, 4)}
                  subtitle={`Sent ${r.lastAmount} · ${shortWhen(r.lastAt)}`}
                  chevron
                  last={i === recents.length - 1}
                  onPress={() => handleSelectRecipient(r.address)}
                  accessibilityLabel={`Send to ${r.address}, last sent ${r.lastAmount}`}
                />
              ))}
            </GroupedSection>
          )}

          {otherAccounts.length > 0 && (
            <GroupedSection header="Your accounts">
              {otherAccounts.map((w, i) => (
                <ListRow
                  key={w.stellarPublic}
                  icon="wallet-outline"
                  title={w.label || 'Account'}
                  subtitle={shortAddr(w.stellarPublic, 4, 4)}
                  chevron
                  last={i === otherAccounts.length - 1}
                  onPress={() => { handleSelectRecipient(w.stellarPublic); setRecipientLabel(w.label || null) }}
                  accessibilityLabel={`Send to your account ${w.label}`}
                />
              ))}
            </GroupedSection>
          )}

          {linked.length > 0 && (
            <GroupedSection header="Top up your cards">
              {linked.map((d, i) => (
                <ListRow
                  key={d.id}
                  iconNode={<TapGlyph size={18} color={Colors.gold} />}
                  iconColor={Colors.gold}
                  title={d.label}
                  subtitle="Add to its tap balance"
                  chevron
                  last={i === linked.length - 1}
                  onPress={() => router.push(`/agent-fund/${d.id}`)}
                  accessibilityLabel={`Top up ${d.label}`}
                />
              ))}
            </GroupedSection>
          )}
        </ScrollView>
        {/* Only once something is typed: a recent, a scan or a tap moves on by itself. */}
        {trimmedRecipient ? (
          <View style={styles.footer}>
            <Button label="Continue" onPress={handleRecipientContinue} disabled={!recipientValid} fullWidth />
          </View>
        ) : null}

        <ProcessingOverlay
          visible={nfcState !== 'idle'}
          variant={nfcState === 'scanning' ? 'nfc' : 'verify'}
          title={nfcState === 'scanning' ? 'Hold their card to the top of your phone' : 'Finding the card’s owner'}
          subtitle="We’ll read their address. Nothing is sent until you review."
          steps={[
            { label: nfcState === 'scanning' ? 'Waiting for card' : 'Card detected', state: nfcState === 'scanning' ? 'active' : 'done' },
            { label: 'Looking up the owner on Stellar', state: nfcState === 'resolving' ? 'active' : 'pending' },
            { label: 'Choose the amount', state: 'pending' },
          ]}
          onCancel={nfcState === 'scanning' ? cancelNfc : undefined}
        />
      </KeyboardAwareScreen>
    )
  }

  return (
    <KeyboardAwareScreen style={styles.container}>
      <ScreenHeader title="Review" onBackPress={() => setStep('amount')} />
      <ScrollView ref={noteScroll} style={styles.flex} contentContainerStyle={styles.pad} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <View style={styles.reviewHero}>
          <Text style={styles.reviewLabel}>You’re sending</Text>
          <AmountText value={toStellarAmount(amountNum)} size={48} asset={code} />
        </View>
        <GroupedSection style={styles.firstGroup}>
          {recipientLabel ? <GroupedRow label="To" value={recipientLabel} /> : null}
          <FullAddress label={recipientLabel ? 'Address' : 'To'} address={trimmedRecipient} />
          {token ? <GroupedRow label="Token issuer" value={shortAddr(token.issuer)} copy={token.issuer} mono /> : null}
          <GroupedRow label="Network fee" value={feeText} />
          {toContract ? <GroupedRow label="Recipient type" value="Smart wallet (contract account)" /> : null}
        </GroupedSection>
        <GroupedSection style={styles.totalGroup}>
          <GroupedRow label="Total" value={totalText} emphasis />
        </GroupedSection>
        {toContract ? (
          <Text style={styles.contractNote}>This is a smart wallet: a contract account, like passkey and post-quantum wallets. It doesn’t use memos, so none is sent.</Text>
        ) : qrMemo ? (
          <GroupedSection header="Memo" footer="From the payment request. The recipient needs it to credit this payment, so it’s sent exactly as scanned.">
            <GroupedRow label={memoTypeLabel(qrMemo.type)} value={qrMemo.value} copy={qrMemo.value} mono />
          </GroupedSection>
        ) : (
        <GroupedSection header="Note" footer="Optional. Sent as a Stellar memo, which anyone can read.">
          <View style={styles.noteField}>
            <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
              style={styles.noteInput}
              value={note}
              onChangeText={setNote}
              // The note is the last thing on the page: bring it above the keyboard.
              onFocus={() => setTimeout(() => noteScroll.current?.scrollToEnd({ animated: false }), 300)}
              placeholder="Add a note"
              placeholderTextColor={Colors.labelTertiary}
              accessibilityLabel="Transaction note, sent as a public Stellar memo"
            />
            <Text style={[styles.noteCount, !memoValid && styles.noteCountError]}>{memoByteLength(note)}/{MEMO_TEXT_MAX_BYTES}</Text>
          </View>
        </GroupedSection>
        )}
        {!memoValid && !toContract ? <ErrorMessage message={`That note is too long. Keep it under ${MEMO_TEXT_MAX_BYTES} characters (emoji and accents count as more than one).`} variant="inline" /> : null}
        {toContract && qrMemo ? <ErrorMessage message="This payment request asks for a memo, but the address is a smart wallet, which can’t receive one. Ask the recipient for a G… address." variant="inline" /> : null}
        {issuerWarning ? <PopupWarning text={issuerWarning} tone="danger" /> : null}
        {recipientError ? <ErrorMessage message={recipientError} variant="inline" /> : null}
        {limitText ? <ErrorMessage message={limitText} variant="inline" /> : null}
        {error ? <ErrorMessage message={error} variant="inline" /> : null}
      </ScrollView>
      <View style={styles.footer}>
        <Button label={`Send ${amountText}`} onPress={() => setShowConfirm(true)} disabled={!memoValid || !recipientValid || amountNum <= 0} fullWidth />
      </View>

      <SignSheet
        visible={showConfirm}
        title={`Send ${amountText}?`}
        // The rows shorten addresses, so the full one is spelled out here.
        message={`To ${groupAddress(trimmedRecipient)}`}
        warning={issuerWarning ?? 'Stellar payments are final. Check the address: a payment can’t be reversed.'}
        tone={issuerWarning ? 'danger' : undefined}
        details={[
          ...(recipientLabel ? [{ label: 'Recipient', value: recipientLabel }] : []),
          { label: 'Network fee', value: feeText },
          ...(token ? [{ label: 'Token issuer', value: `${token.issuer.slice(0, 6)}…${token.issuer.slice(-6)}`, mono: true }] : []),
          ...(qrMemo ? [{ label: memoTypeLabel(qrMemo.type), value: qrMemo.value, mono: true }] : note.trim() ? [{ label: 'Public note', value: note.trim() }] : []),
          { label: 'Total', value: totalText, emphasis: true },
        ]}
        signLabel="Sign & send"
        onSign={handleSend}
        onClose={() => setShowConfirm(false)}
        loading={sending}
      />

      <ProcessingOverlay
        visible={sending}
        title={`Sending ${amountText}`}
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

/** A big tappable way to pick who: Scan QR, Tap a card. */
function WayTile({ icon, title, subtitle, onPress }: { icon: ReactNode; title: string; subtitle: string; onPress: () => void }) {
  return (
    <PressableScale style={styles.wayTile} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title}. ${subtitle}`}>
      <View style={styles.wayDisc}>{icon}</View>
      <Text style={styles.wayTitle} numberOfLines={1}>{title}</Text>
      <Text style={styles.waySub} numberOfLines={2}>{subtitle}</Text>
    </PressableScale>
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
 * An amount with every decimal it has (up to Stellar's 7) and grouped
 * thousands: "1,234.5678901". `minDecimals` pads short ones ("5" → "5.00").
 */
export function exactAmount(value: number | string, minDecimals = 0): string {
  const [whole, frac = ''] = (typeof value === 'number' ? toStellarAmount(value) : value).split('.')
  const decimals = frac.padEnd(minDecimals, '0')
  return groupThousands(whole) + (decimals ? `.${decimals}` : '')
}

const groupThousands = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/**
 * True when a submit got no answer (timeout, dropped connection): the
 * transaction may still reach the ledger, unlike one Stellar refused.
 */
export function isUnconfirmed(raw: string): boolean {
  return /timed out|timeout|aborted|network error|network request failed|\b504\b/i.test(raw)
}

/** Advance widths in Jost Medium, in em (measured from the font file, rounded up). */
const DIGIT_EM = 0.63
const POINT_EM = 0.32
const LETTER_EM = 0.68

/**
 * Font size for a big amount so it fits one line: steps down with the width
 * of its characters in Jost, from `size` to a 22dp floor, so a 7-decimal
 * amount on a 360dp phone at 1.3× text shrinks instead of being clipped.
 * `adjustsFontSizeToFit` stays on as the safety net.
 */
export function fitAmountSize(text: string, size: number, room: number, fontScale = 1): number {
  let em = 0
  for (const c of text || '0') em += /[.,\s]/.test(c) ? POINT_EM : /[A-Za-z]/.test(c) ? LETTER_EM : DIGIT_EM
  const scale = Math.min(fontScale, FontScaleCap.display)
  return Math.max(22, Math.min(size, Math.floor(room / (em * scale))))
}

/** Line height for a big Jost amount (same 1.2 ratio as `Type.display`). */
export const amountLineHeight = (fontSize: number) => Math.round(fontSize * 1.2)

/** Big amount in the brand face, auto-shrinking, thousands grouped; unit beside it in secondary label. */
export function AmountText({ value, size = 56, asset = 'XLM' }: { value: string; size?: number; asset?: string }) {
  const { width, fontScale } = useWindowDimensions()
  // Keep what was typed ("1250." while entering decimals); only add the commas.
  const [whole, ...rest] = (value || '0').split('.')
  const shown = [whole.includes(',') ? whole : groupThousands(whole), ...rest].join('.')
  // 16dp margins each side, the unit (~15dp a letter at 22pt) and the 6dp gap.
  const room = width - 2 * Layout.gutter - asset.length * 15 * Math.min(fontScale, FontScaleCap.display) - 6
  const fontSize = fitAmountSize(shown, size, room, fontScale)
  return (
    <View style={styles.amountRow} accessible accessibilityLabel={`${shown} ${asset}`}>
      <Text
        style={[styles.amountBig, { fontSize, lineHeight: amountLineHeight(fontSize) }, !value && styles.amountEmpty]}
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

/**
 * What can be spent, for "Available …" lines: cut to 2 decimals, never rounded
 * up, so it can't promise more than there is. Below 1 every decimal shows, so
 * a 0.004 USDC balance doesn't read as 0.
 */
export function formatAvailable(n: number): string {
  if (!(n > 0)) return '0.00'
  return n >= 1 ? formatListAmount(n) : exactAmount(n, 2)
}

/** An address in groups of four, the way people compare them. */
export const groupAddress = (a: string) => a.replace(/(.{4})(?=.)/g, '$1 ')

/** A list row with the whole address, wrapped; tap to copy. For anything the user is agreeing to. */
export function FullAddress({ label, address, last }: { label: string; address: string; last?: boolean }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  const copy = () => { Clipboard.setStringAsync(address).then(() => setCopied(true)).catch(() => {}) }
  return (
    <ListControl label={label} last={last}>
      <PressableScale style={styles.fullAddress} onPress={copy} accessibilityRole="button" accessibilityLabel={copied ? 'Copied' : `${label} ${address}. Copy`}>
        <Text style={styles.fullAddressText}>{groupAddress(address)}</Text>
        <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={16} color={copied ? Colors.gold : Colors.labelSecondary} />
      </PressableScale>
    </ListControl>
  )
}

/** G…-address shortened in the middle for display (the full value is copied). */
export function shortAddr(a: string, head = 6, tail = 6) {
  return a.length > head + tail + 1 ? `${a.slice(0, head)}…${a.slice(-tail)}` : a
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  stretch: { alignSelf: 'stretch' },
  pad: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.md },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },

  // Amount entry: chip, big number, one caption line, keypad, button.
  amountArea: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: Layout.gutter, paddingVertical: Spacing.sm },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: 6, maxWidth: '100%' },
  amountBig: { ...Type.display, flexShrink: 1 },
  amountEmpty: { color: Colors.labelTertiary },
  amountAsset: { ...Type.title2, fontFamily: Fonts.displayRg, flexShrink: 0, color: Colors.labelSecondary },
  availRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, maxWidth: '100%' },
  avail: { ...Type.subhead, flexShrink: 1, color: Colors.labelSecondary, fontVariant: ['tabular-nums'] },
  maxPill: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 16, backgroundColor: Colors.groupedBg },
  maxText: { ...Type.subhead, fontWeight: '600', color: Colors.goldText },
  contractNote: { ...Type.footnote, color: Colors.labelSecondary, marginTop: 12, marginHorizontal: 4 },
  reserve: { ...Type.footnote, alignSelf: 'stretch', color: Colors.labelTertiary, textAlign: 'center' },
  warn: { ...Type.footnote, alignSelf: 'stretch', color: Colors.warning, textAlign: 'center' },

  assetChip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingLeft: 6, paddingRight: 12, borderRadius: 18, backgroundColor: Colors.groupedBg },
  assetText: { ...Type.subhead, fontWeight: '600', color: Colors.white },
  // Who: address field, two ways, recents
  field: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: 48, paddingLeft: 12, paddingRight: Spacing.sm, borderWidth: 1, borderColor: 'transparent', borderRadius: Layout.groupRadius, backgroundColor: Colors.fillTertiary, marginTop: Spacing.sm },
  fieldError: { borderColor: Colors.danger },
  addressInput: { ...Type.subhead, flex: 1, color: Colors.white, fontFamily: Fonts.mono, paddingVertical: 12, textAlignVertical: 'center' },
  clear: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  pastePill: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 16, backgroundColor: Colors.goldTint },
  pasteText: { ...Type.subhead, fontWeight: '600', color: Colors.goldText },
  ways: { flexDirection: 'row', gap: 12, marginTop: Spacing.md },
  wayTile: { flex: 1, gap: 4, padding: Spacing.md, borderRadius: 16, backgroundColor: Colors.groupedBg },
  wayDisc: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.goldTint, marginBottom: Spacing.sm },
  wayTitle: { ...Type.headline },
  waySub: { ...Type.footnote },
  // Amount: who it goes to
  toPill: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, maxWidth: '100%', minHeight: 40, paddingLeft: 6, paddingRight: 14, borderRadius: 20, backgroundColor: Colors.groupedBg, marginBottom: Spacing.lg },
  toAvatar: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.goldTint },
  toName: { ...Type.subhead, fontWeight: '600', color: Colors.white, flexShrink: 1 },
  toAddr: { ...Type.subhead, color: Colors.labelSecondary, fontFamily: Fonts.mono },
  fullAddress: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: 44 },
  fullAddressText: { ...Type.subhead, flex: 1, color: Colors.white, fontFamily: Fonts.mono },

  // Review
  reviewHero: { alignItems: 'center', gap: 4, paddingTop: Spacing.md, paddingBottom: Spacing.sm },
  reviewLabel: { ...Type.subhead, alignSelf: 'stretch', textAlign: 'center', color: Colors.labelSecondary },
  firstGroup: { marginTop: Spacing.md },
  totalGroup: { marginTop: Spacing.sm },
  noteField: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: Layout.rowHeight, paddingHorizontal: Layout.gutter },
  noteInput: { ...Type.body, flex: 1, color: Colors.white, paddingVertical: 10 },
  noteCount: { ...Type.footnote, color: Colors.labelTertiary, fontVariant: ['tabular-nums'] },
  noteCountError: { color: Colors.danger },
  failRows: { alignSelf: 'stretch', marginTop: Spacing.md },
})
