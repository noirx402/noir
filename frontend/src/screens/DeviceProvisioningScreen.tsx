import { useState, useEffect, useRef, useMemo } from 'react'
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  Linking,
  ScrollView,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  useWindowDimensions,
} from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { NfcScanPulse } from '@/components/brand/NfcScanPulse'
import { VerifyingPulse } from '@/components/brand/VerifyingPulse'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { sha256 } from '@noble/hashes/sha2.js'
import { Buffer } from 'buffer'
import { nfcService } from '@/services/nfc'
import { fxRateService } from '@/services/fxRates'
import { nfcUnavailableCopy } from '@/lib/nfcAvailability'
import { useNfc } from '@/hooks/useNfc'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, Fonts, Layout, Type } from '@/constants/theme'
import { Group, GroupControl, GroupRow, GroupValueRow } from '@/components/ui/List'
import { CardFace } from '@/components/ui/CardFace'
import { Segmented } from '@/components/ui/Segmented'
import { TokenIcon } from '@/components/TokenIcon'
import { usdStablecoins } from '@/domain/assets'
import type { TokenBalance } from '@/types'
import { AgentIntro, agentIntroSeen } from '@/components/flow/AgentIntro'
import { Sheet } from '@/components/popup/Popup'
import { Button } from '@/components/Button'
import { x402, defaultCardPolicy, buildAgentPolicy, CARD_LIMITS, type CardTokenChoice, DeviceOwnedByOtherWalletError, type DeviceOwnership } from '@/domain/x402'
import { walletService } from '@/services/wallet'
import { stellarService } from '@/services/stellar-service'
import { AppConfig } from '@/constants/config'
import { Device } from '@/types'
import { useRouter } from 'expo-router'
import { logger } from '@/lib/logger'
import * as ClipboardX from 'expo-clipboard'
import { ErrorState, NetworkTag } from '@/components/ui/ErrorState'
import { TextAction } from '@/components/ui/List'
import { tagSummary, type TagModel } from '@/lib/nfcHardware'
import { TapGlyph } from '@/components/brand/BrandGlyph'

/** Limit choices on the link sheet, per token; the defaults are among them. */
const LIMIT_PRESETS: Record<CardTokenChoice, { perPayment: number[]; daily: number[] }> = {
  USDC: { perPayment: [25, 50, 100, 250], daily: [100, 250, 500, 1_000] },
  XLM: { perPayment: [100, 250, 500, 1_000], daily: [500, 1_000, 2_500, 5_000] },
}

type Step =
  | 'intro'
  | 'scanning'
  | 'checking'
  | 'confirm'
  | 'registering'
  | 'success'
  | 'owned_other'
  | 'already_linked'
  | 'error'

const LABELS = ['My Wallet Card', 'Daily Carry', 'Home Key']

const OTHER = 'Custom'

// Ordered provisioning phases shown in the progress tracker.
type Phase = 'keys' | 'agent' | 'chain'
const PHASES: { key: Phase; label: string }[] = [
  { key: 'keys', label: 'Unlock wallet keys' },
  { key: 'agent', label: 'Create payment agent' },
  { key: 'chain', label: 'Register on Stellar' },
]

const hashTagUid = (uid: string) => {
  const hash = sha256(new TextEncoder().encode(uid))
  return Buffer.from(hash.buffer, hash.byteOffset, hash.byteLength).toString('hex')
}

/** Map raw scan / RPC / contract errors to something a person can act on. */
function describeError(registerError: string, scanError: string | null) {
  const msg = registerError || scanError || ''
  if (!registerError) {
    return {
      kind: 'tagRead' as const,
      icon: 'radio-outline' as const,
      title: 'Couldn’t read the card',
      body: 'Hold it flat on the back of the phone, near the camera, until it vibrates.',
      raw: scanError ?? '',
    }
  }
  if (msg.includes('does not exist on-chain') || msg.includes('Account not found')) {
    return { kind: 'unfunded' as const, icon: 'wallet-outline' as const, title: 'Wallet not funded yet', body: 'New Stellar wallets need a little XLM before they can sign.', raw: msg }
  }
  if (/insufficient|underfunded|INSUFFICIENT/i.test(msg)) {
    return { kind: 'lowBalance' as const, icon: 'wallet-outline' as const, title: 'Not enough XLM', body: 'Add a little XLM to cover the network fee, then try again.', raw: msg }
  }
  if (/timed out|network|fetch|unreachable/i.test(msg)) {
    return { kind: 'offline' as const, icon: 'cloud-offline-outline' as const, title: 'Stellar didn’t respond', body: 'Check your connection and try again. Anything already done on Stellar is kept, not repeated.', raw: msg }
  }
  // registerDeviceAndAgentOnChain already absorbs AlreadyRegistered, so a #4
  // reaching here is agent_registry InvalidPolicy (e.g. expiry in the past).
  if (msg.includes('Error(Contract, #4)') || msg.includes('InvalidPolicy')) {
    return { kind: 'generic' as const, icon: 'options-outline' as const, title: 'Stellar rejected the card’s settings', body: 'The agent’s spending settings weren’t accepted. Try linking again.', raw: msg }
  }
  if (msg.includes('not configured')) {
    return { kind: 'notConfigured' as const, icon: 'construct-outline' as const, title: 'Cards aren’t available on this network yet', body: 'The card contracts aren’t deployed here in this version. Sending and receiving still work.', raw: msg }
  }
  if (msg.includes('No wallet loaded') || msg.includes('No agent public key')) {
    return { kind: 'generic' as const, icon: 'key-outline' as const, title: 'Wallet locked', body: 'Unlock or set up your wallet, then try linking again.', raw: msg }
  }
  return { kind: 'generic' as const, icon: 'alert-circle-outline' as const, title: 'Couldn’t link the card', body: 'Something went wrong while linking. Trying again is safe: anything already done on Stellar is kept, not repeated.', raw: msg }
}

export function DeviceProvisioningScreen() {
  const router = useRouter()
  const { width: screenW, height: screenH } = useWindowDimensions()
  // Illustrations scale with the phone: ~200 on a 390 dp phone, smaller on 360.
  const artSize = Math.round(Math.min(200, screenW * 0.5))
  const { isSupported, unavailableReason, isEnabled, error, scanTag, goToNfcSettings, clearTag } = useNfc()
  const { user, addDevice, network } = useAppStore()
  const [step, setStep] = useState<Step>('intro')
  // What the card holds and pays with. USDC by default: it is what QR and
  // shop payments are priced in. XLM stays available.
  // Like MetaMask Card's token list: every verified dollar stablecoin on this
  // network, then XLM. On-chain a card's policy allows exactly one token.
  const tokenOptions = useMemo(() => [
    ...usdStablecoins(network === 'mainnet' ? 'mainnet' : 'testnet').map((a) => ({ code: a.code, issuer: a.issuer as string | undefined, name: a.name.replace(' (testnet)', '') })),
    { code: 'XLM', issuer: undefined as string | undefined, name: 'Stellar Lumens' },
  ], [network])
  const [cardToken, setCardToken] = useState<string>('USDC')
  // Dollar stablecoins share the USDC limits; XLM has its own.
  const limitKind: CardTokenChoice = cardToken === 'XLM' ? 'XLM' : 'USDC'
  // The limits the owner signs; they start at the token's defaults.
  const [perPayment, setPerPayment] = useState<number>(CARD_LIMITS.USDC.perPayment)
  const [daily, setDaily] = useState<number>(CARD_LIMITS.USDC.daily)
  const chooseToken = (code: string) => {
    const kind: CardTokenChoice = code === 'XLM' ? 'XLM' : 'USDC'
    if (kind !== limitKind) { setPerPayment(CARD_LIMITS[kind].perPayment); setDaily(CARD_LIMITS[kind].daily) }
    setCardToken(code)
  }
  const chosen = tokenOptions.find((t) => t.code === cardToken) ?? tokenOptions[0]
  const [walletTokens, setWalletTokens] = useState<TokenBalance[] | null>(null)
  const walletHas = (t: { code: string; issuer?: string }): string | null => {
    if (t.code === 'XLM') return balanceXlm && balanceXlm !== '—' ? Number(balanceXlm).toLocaleString('en-US', { maximumFractionDigits: 2 }) : null
    const b = walletTokens?.find((x) => x.code === t.code && x.issuer === t.issuer)
    return b ? Number(b.balance).toLocaleString('en-US', { maximumFractionDigits: 2 }) : null
  }
  // The card-agent explainer: shown before the first link, reopenable.
  const [showIntro, setShowIntro] = useState(false)
  useEffect(() => { agentIntroSeen().then((seen) => { if (!seen) setShowIntro(true) }).catch(() => {}) }, [])
  const [label, setLabel] = useState(LABELS[0])
  const [customName, setCustomName] = useState('')
  const previewLabel = (label === OTHER ? customName.trim() : label) || `${user?.displayName || 'My'} Card`

  const [displayLabel, setDisplayLabel] = useState('')
  const [agentPubKey, setAgentPubKey] = useState('')
  const [tagUid, setTagUid] = useState('')
  const [tagModel, setTagModel] = useState<TagModel | undefined>(undefined)
  const [statusMessage, setStatusMessage] = useState('')
  const [registerError, setRegisterError] = useState('')
  const [balanceXlm, setBalanceXlm] = useState<string | null>(null)
  const [funding, setFunding] = useState(false)
  // The fee is in XLM; like other wallets, show it in dollars on Mainnet.
  const [xlmUsd, setXlmUsd] = useState<number | null>(null)
  useEffect(() => { fxRateService.getRates().then((r) => setXlmUsd(r.xlmToUsd)).catch(() => {}) }, [])
  // null = still loading, which is not the same as empty.
  const noXlm = balanceXlm !== null && Number(balanceXlm) === 0
  const [tagHash, setTagHash] = useState('')
  const [ownership, setOwnership] = useState<DeviceOwnership | null>(null)
  const [phase, setPhase] = useState<Phase>('keys')
  const [showErrorDetail, setShowErrorDetail] = useState(false)
  const inputRef = useRef<TextInput>(null)
  // The custom-name field is the last row: once the keyboard is fully up
  // (and the screen has shrunk), scroll it into view.
  useEffect(() => {
    if (label !== OTHER) return
    const sub = Keyboard.addListener('keyboardDidShow', () => setTimeout(() => introScroll.current?.scrollToEnd({ animated: true }), 50))
    return () => sub.remove()
  }, [label])
  const introScroll = useRef<ScrollView>(null)
  // Bumped on every scan and on cancel: a scan that finishes after the
  // person cancelled or closed the screen must not move the flow on.
  const scanGen = useRef(0)
  useEffect(() => () => { scanGen.current++; void nfcService.cancelRead() }, [])

  const FRIENDBOT_URL = stellarService.networkName === 'testnet'
    ? `https://friendbot-testnet.stellar.org`
    : null

  useEffect(() => {
    if (step !== 'confirm' || !user?.stellarPublicKey) return
    ;(async () => {
      const funded = await stellarService.accountExists(user.stellarPublicKey)
      if (!funded) {
        setFunding(true)
        const ok = await stellarService.fundAccount(user.stellarPublicKey, 3)
        if (ok) {
          await stellarService.waitForAccount(user.stellarPublicKey)
        }
        setFunding(false)
      }
      try {
        const bal = await stellarService.getBalanceStrict(user.stellarPublicKey)
        setBalanceXlm(bal.xlm.toFixed(2))
        setWalletTokens(bal.tokens)
      } catch {
        setBalanceXlm('—')
      }
    })()
  }, [step, user?.stellarPublicKey])

  const handleScan = async () => {
    const gen = ++scanGen.current
    setStep('scanning')
    try {
      const tag = await scanTag()
      if (gen !== scanGen.current) return
      if (!tag || !tag.uid) {
        setStep('error')
        return
      }

      const _displayLabel = label === OTHER && customName.trim()
        ? customName.trim()
        : label || `${user?.displayName || 'My'} Card`

      setDisplayLabel(_displayLabel)
      setTagUid(tag.uid)
      setTagModel(tag.model)

      // Check on-chain ownership BEFORE asking for a signature, so the user
      // never signs a transaction that is guaranteed to fail.
      const hashHex = hashTagUid(tag.uid)
      setTagHash(hashHex)
      const walletPub = user?.stellarPublicKey
      if (walletPub) {
        setStep('checking')
        try {
          const owned = await x402.getDeviceOwnership(hashHex, walletPub)
          if (gen !== scanGen.current) return
          setOwnership(owned)
          if (owned.status === 'other') { setStep('owned_other'); return }
          if (owned.status === 'mine') { setStep('already_linked'); return }
        } catch (e: any) {
          // Lookup failure is non-fatal: registerDeviceAndAgentOnChain re-checks.
          logger.warn('[provision] ownership check failed, continuing:', e?.message)
        }
      }
      if (gen !== scanGen.current) return
      setStep('confirm')
    } catch {
      if (gen === scanGen.current) setStep('error')
    }
  }

  const cancelScan = () => { scanGen.current++; void nfcService.cancelRead(); reset() }

  const handleRegister = async () => {
    setStep('registering')
    setRegisterError('')
    setShowErrorDetail(false)
    setPhase('keys')

    try {
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) {
        setStep('error')
        setRegisterError('No wallet loaded.')
        return
      }

      const hashHex = tagHash || hashTagUid(tagUid)

      // Each NFC card gets its OWN agent (independent balance + budget).
      // If this device hash already has an agent (re-provisioning), reuse it;
      // otherwise allocate a fresh HD-derived agent index.
      setPhase('agent')
      // Never fall back to a shared key: two cards on one agent key would let
      // either card's agent spend from the other's tap balance.
      let _agentPubKey = ''
      const existingIdx = await x402.getAgentIndexForDevice(hashHex)
      if (existingIdx != null) {
        _agentPubKey = (await x402.getAgent(existingIdx))?.publicKey ?? ''
      } else {
        _agentPubKey = (await x402.createAgent({ label: displayLabel, deviceHash: hashHex })).publicKey
      }
      setAgentPubKey(_agentPubKey)

      if (!_agentPubKey) {
        setStep('error')
        setRegisterError('No agent public key — wallet may be uninitialized.')
        return
      }

      const newDevice: Device = {
        id: hashHex,
        userId: user?.id || 'local',
        deviceUidHash: hashHex,
        label: displayLabel,
        agentPublicKey: _agentPubKey,
        tagModel,
        status: 'active',
        dailySpendLimitCents: 500000,
        accumulatedTodayCents: 0,
        lastTapAt: null,
        createdAt: new Date().toISOString(),
      }

      // ── Register device + agent sharing one Horizon account load ──
      setPhase('chain')
      try {
        // Already-registered is handled inside; anything else (incl.
        // agent_registry InvalidPolicy) must surface as an error.
        await x402.registerDeviceAndAgentOnChain({
          walletSecret: keys.stellarSecret,
          deviceHashHex: hashHex,
          agentPublicKey: _agentPubKey,
          tagModel,
          policy: { ...buildAgentPolicy({ maxAmountXlm: perPayment, dailyXlm: daily, expiryDays: 0 }), token: defaultCardPolicy(chosen.issuer ? { code: chosen.code, issuer: chosen.issuer } : 'XLM').token },
        })
      } catch (e: any) {
        if (e instanceof DeviceOwnedByOtherWalletError) {
          setOwnership({ status: 'other', owner: e.owner, agent: '', createdAt: e.createdAt, active: true })
          setStep('owned_other')
          return
        }
        // The card is this wallet's, with another agent's limits: list it, so it can be revoked from its page.
        if (e?.otherAgent) addDevice(newDevice)
        throw e
      }

      addDevice(newDevice)
      setStep('success')
    } catch (err: any) {
      setRegisterError(err?.message ?? 'Registration failed')
      setStep('error')
    }
  }

  const fundWallet = async () => {
    const pk = user?.stellarPublicKey
    if (!pk) return
    setStatusMessage('Getting free test XLM')
    const ok = await stellarService.fundAccount(pk, 5)
    if (ok) {
      await stellarService.waitForAccount(pk)
      try {
        const bal = await stellarService.getBalanceStrict(pk)
        setBalanceXlm(bal.xlm.toFixed(2))
      } catch {
        setBalanceXlm('—')
      }
      setStatusMessage('Done. Your wallet has test XLM.')
    } else {
      setStatusMessage('Couldn’t get test XLM. Check your connection and try again.')
    }
  }

  const reset = () => {
    setStep('intro')
    setStatusMessage('')
    setDisplayLabel('')
    setAgentPubKey('')
    setTagUid('')
    setTagModel(undefined)
    setRegisterError('')
    setTagHash('')
    setOwnership(null)
    setPhase('keys')
    setShowErrorDetail(false)
    clearTag()
  }

  const errorInfo = describeError(registerError, error)
  const onMainnet = network === 'mainnet'
  const close = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/pos'))
  const copyMyAddress = async () => {
    if (!user?.stellarPublicKey) return
    await ClipboardX.setStringAsync(user.stellarPublicKey)
    setStatusMessage('Address copied')
  }
  const formatSecs = (s: number | null) => (s ? new Date(s * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
  const short = (k?: string) => (k ? `${k.slice(0, 4)}…${k.slice(-4)}` : '—')
  const PHASE_LABELS = ['Card read', ...PHASES.map((p) => p.label)]
  const phaseIndex = PHASES.findIndex((x) => x.key === phase) + 1

  let content: React.ReactNode = null
  if (step === 'intro' && !isSupported) {
    const copy = nfcUnavailableCopy(unavailableReason ?? 'no-hardware')
    content = <ErrorState icon="phone-portrait-outline" tone="neutral" title={copy.title} message={copy.message} primary={{ label: 'Back to wallet', onPress: close }} />
  } else if (step === 'intro' && !isEnabled) {
    content = <ErrorState icon="radio-outline" tone="neutral" title="NFC is off" message="Turn on NFC in your phone’s settings to link a card." primary={{ label: 'Open NFC settings', icon: 'settings-outline', onPress: goToNfcSettings }} secondary={{ label: 'Not now', onPress: close }} />
  } else if (step === 'intro' && showIntro) {
    content = <AgentIntro onDone={() => setShowIntro(false)} />
  } else if (step === 'intro') {
    content = (
      <>
        <ScrollView ref={introScroll} style={styles.flex} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {/* Live preview of the card being linked, Wallet style. */}
          <CardFace label={previewLabel} caption="Tap to pay" status="Ready to link" maxWidth={320} style={styles.preview} />
          <Text style={[Type.title2, styles.textCenter]} accessibilityRole="header">Link a card</Text>
          <Text style={[Type.subhead, styles.textCenter, styles.lead]}>Any NFC card or sticker works. Give it a name, then tap it on your phone.</Text>
          <Group header="Name">
            {[...LABELS, OTHER].map((l, i, all) => (
              <GroupRow
                key={l}
                title={l === OTHER ? 'Custom name' : l}
                right={label === l ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : undefined}
                last={i === all.length - 1 && label !== OTHER}
                onPress={() => { setLabel(l); setCustomName(''); if (l === OTHER) setTimeout(() => inputRef.current?.focus(), 50) }}
                accessibilityLabel={`${l === OTHER ? 'Custom name' : l}${label === l ? ', selected' : ''}`}
              />
            ))}
            {label === OTHER && (
              <View style={styles.inputRow}>
                <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold} ref={inputRef} style={styles.customInput} placeholder="Card name" placeholderTextColor={Colors.labelTertiary} value={customName} onChangeText={setCustomName} maxLength={32}
                  accessibilityLabel="Card name" returnKeyType="done" />
              </View>
            )}
          </Group>
        </ScrollView>
        <View style={styles.footer}>
          <Button label="Scan card" icon="radio" onPress={handleScan} disabled={label === OTHER && !customName.trim()} fullWidth />
          <TextAction label="How card agents work" icon="information-circle-outline" onPress={() => setShowIntro(true)} />
        </View>
      </>
    )
  } else if (step === 'scanning' || step === 'checking') {
    content = (
      <>
        <View style={styles.center}>
          {step === 'scanning' ? <NfcScanPulse size={artSize} /> : <VerifyingPulse size={Math.round(artSize * 0.8)} />}
          <Text style={styles.title} accessibilityRole="header">{step === 'scanning' ? 'Hold your card to the phone' : 'Checking the card'}</Text>
          <Text style={styles.body}>{step === 'scanning' ? 'Keep it flat on the back, near the camera.' : 'Making sure it isn’t linked to another wallet.'}</Text>
        </View>
        <View style={styles.footer}><Button label="Cancel" variant="gray" onPress={cancelScan} fullWidth /></View>
      </>
    )
  } else if (step === 'confirm') {
    content = (
      <View style={styles.center}>
        <CardFace label={displayLabel || 'Your card'} caption={tagSummary(tagModel)} status="Card read · ready to sign" maxWidth={320} />
      </View>
    )
  } else if (step === 'registering') {
    content = (
      <>
        <View style={styles.center}>
          <VerifyingPulse size={Math.round(artSize * 0.75)} />
          <Text style={styles.title} accessibilityRole="header">Linking {displayLabel || 'your card'}</Text>
          <Text style={styles.body}>Keep the app open. This takes a few seconds.</Text>
        </View>
        <View style={styles.steps}>
          {PHASE_LABELS.map((l, i) => <StepRow key={l} done={i < phaseIndex} active={i === phaseIndex} label={l} />)}
        </View>
      </>
    )
  } else if (step === 'success') {
    content = (
      <>
        <View style={styles.center}>
          <CardFace label={displayLabel || 'Your card'} caption="Tap to pay" status="Linked on Stellar" statusColor={Colors.success} maxWidth={320} />
          <Text style={styles.title} accessibilityRole="header">Card linked</Text>
          <Text style={styles.body}>Add {cardToken} to its tap balance to start paying. Taps spend only that balance, within the limits you signed.</Text>
        </View>
        <View style={styles.footer}>
          <Button label="Top up card" onPress={() => { const id = tagHash; reset(); router.replace(id ? `/agent-fund/${id}` : '/(tabs)/pos') }} fullWidth />
          <TextAction label="Done" onPress={() => { reset(); router.replace('/(tabs)/pos') }} />
        </View>
      </>
    )
  } else if (step === 'owned_other' && ownership && ownership.status !== 'free') {
    content = (
      <ErrorState
        icon="lock-closed-outline" tone="danger"
        title="This card belongs to another wallet"
        message="It’s already registered on Stellar to a different owner, so it can’t be linked here."
        primary={{ label: 'Scan a different card', icon: 'radio', onPress: reset }}
        secondary={{ label: 'View owner on explorer', onPress: () => Linking.openURL(`https://stellar.expert/explorer/${onMainnet ? 'public' : 'testnet'}/account/${ownership.owner}`) }}
      >
        <Group style={styles.errorGroup}>
          <GroupValueRow label="Owner" value={short(ownership.owner)} mono />
          <GroupValueRow label="Linked" value={formatSecs(ownership.createdAt)} />
        </Group>
      </ErrorState>
    )
  } else if (step === 'already_linked') {
    content = (
      <ErrorState icon="checkmark-circle-outline" tone="success" title="Already linked to you" message={`${displayLabel || 'This card'} is already one of your cards. Nothing to do.`}
        primary={{ label: 'View my cards', onPress: () => { reset(); router.replace('/(tabs)/pos') } }}
        secondary={{ label: 'Scan another card', onPress: reset }} />
    )
  } else if (step === 'error') {
    const k = errorInfo.kind
    if (k === 'unfunded' && !onMainnet) {
      content = (
        <ErrorState icon={errorInfo.icon} tone="brand" title={errorInfo.title} message={`${errorInfo.body} On Testnet it’s free.`} details={errorInfo.raw}
          primary={{ label: funding ? 'Funding…' : 'Get free test XLM', loading: funding, onPress: async () => { setFunding(true); await fundWallet(); setFunding(false) } }}
          secondary={{ label: 'Try again', onPress: reset }}>
          <NetworkTag network="testnet" />
          {!!statusMessage && <Text style={styles.status}>{statusMessage}</Text>}
        </ErrorState>
      )
    } else if (k === 'unfunded') {
      content = (
        <ErrorState icon={errorInfo.icon} tone="brand" title="Add XLM to get started" message="Stellar needs at least 2 XLM in a new wallet before it can sign. Send XLM here from an exchange or another wallet." details={errorInfo.raw}
          primary={{ label: 'Copy address', icon: 'copy-outline', onPress: copyMyAddress }}
          secondary={{ label: 'Show QR code', onPress: () => router.push('/receive') }}>
          <NetworkTag network="mainnet" />
          <View style={styles.addrBox}>
            <Text style={styles.addrLabel}>Your address</Text>
            <Text style={styles.addr} selectable>{user?.stellarPublicKey}</Text>
          </View>
          {!!statusMessage && <Text style={styles.status}>{statusMessage}</Text>}
        </ErrorState>
      )
    } else if (k === 'lowBalance') {
      content = <ErrorState icon={errorInfo.icon} tone="warning" title={errorInfo.title} message={errorInfo.body} details={errorInfo.raw} primary={{ label: 'Add XLM', onPress: () => router.push('/receive') }} secondary={{ label: 'Try again', onPress: reset }} />
    } else if (k === 'notConfigured') {
      content = <ErrorState icon={errorInfo.icon} tone="neutral" title={errorInfo.title} message={errorInfo.body} details={errorInfo.raw} primary={{ label: onMainnet ? 'Switch to Testnet' : 'Back to wallet', onPress: () => { if (onMainnet) useAppStore.getState().setNetwork('testnet'); close() } }} />
    } else {
      content = <ErrorState icon={errorInfo.icon} tone={k === 'offline' ? 'neutral' : k === 'tagRead' ? 'warning' : 'danger'} title={errorInfo.title} message={errorInfo.body} details={errorInfo.raw}
        primary={{ label: k === 'tagRead' ? 'Scan again' : 'Try again', icon: k === 'tagRead' ? 'radio' : 'refresh', onPress: reset }}
        secondary={k === 'tagRead' ? { label: 'Cancel', onPress: close } : undefined} />
    }
  }

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.header}>
        {step !== 'registering' && (
          <PressableScale style={styles.close} onPress={close} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={26} color={Colors.white} />
          </PressableScale>
        )}
      </View>
      {/* The name field and Scan button stay above the keyboard. */}
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>{content}</KeyboardAvoidingView>

      <Sheet
        visible={step === 'confirm'}
        onClose={reset}
        title={`Link ${displayLabel}`}
        subtitle="Sign once to link it. It works until you revoke it."
        footer={
          <>
            {noXlm
              ? <Text style={styles.sheetWarn}>Your wallet has no XLM yet. Stellar’s network fee is paid in XLM, so add some before linking.</Text>
              : <Text style={styles.sheetNote}>
                  {network === 'mainnet'
                    ? `Network fee under ${xlmUsd ? `$${Math.max(0.01, xlmUsd).toFixed(2)}` : '1 XLM'}, paid in XLM from your wallet`
                    : 'Network fee under 1 test XLM, paid from your wallet'}
                </Text>}
            <Button
              label={funding ? 'Funding…' : noXlm ? 'No XLM to sign with' : 'Sign & link'}
              icon="finger-print-outline"
              onPress={handleRegister}
              disabled={noXlm || funding}
              fullWidth
            />
          </>
        }
      >
        {/* Scrolls when a small phone or a large font makes the sheet taller than the screen. */}
        <ScrollView style={{ maxHeight: Math.round(screenH * 0.5) }} bounces={false} showsVerticalScrollIndicator={false}>
          <Group raised style={styles.sheetGroupFirst} header="Card pays with" footer="The card holds and spends only this token. You can switch it later while its tap balance is empty.">
            {tokenOptions.map((t, i) => {
              const has = walletHas(t)
              const on = t.code === cardToken
              return (
                <GroupRow
                  key={t.code}
                  iconNode={<TokenIcon asset={t.issuer ? { code: t.code, issuer: t.issuer } : 'XLM'} size={32} />}
                  title={t.code}
                  subtitle={has != null ? `${t.name} · ${has} in wallet` : `${t.name} · none in wallet yet`}
                  right={on ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : undefined}
                  last={i === tokenOptions.length - 1}
                  onPress={() => chooseToken(t.code)}
                  accessibilityLabel={`${t.name}${on ? ', selected' : ''}`}
                />
              )
            })}
          </Group>
          <Group raised header="Limits" footer="Enforced on Stellar. Change them anytime on the card’s page.">
            <GroupControl label="Most per payment" value={`${perPayment.toLocaleString()} ${cardToken}`}>
              <Segmented
                value={String(perPayment)}
                options={LIMIT_PRESETS[limitKind].perPayment.map((v) => ({ value: String(v), label: v.toLocaleString() }))}
                onChange={(v) => { const n = Number(v); setPerPayment(n); if (n > daily) setDaily(n) }}
              />
            </GroupControl>
            <GroupControl label="Most per day" value={`${daily.toLocaleString()} ${cardToken}`} last>
              <Segmented
                value={String(daily)}
                options={LIMIT_PRESETS[limitKind].daily.map((v) => ({ value: String(v), label: v.toLocaleString() }))}
                onChange={(v) => { const n = Number(v); setDaily(n); if (perPayment > n) setPerPayment(n) }}
              />
            </GroupControl>
          </Group>
        </ScrollView>
      </Sheet>
    </SafeAreaView>
  )
}

function StepRow({ done, active, label }: { done: boolean; active: boolean; label: string }) {
  return (
    <View style={styles.stepRow} accessibilityLabel={`${label}${done ? ', done' : active ? ', in progress' : ''}`}>
      <View style={styles.stepMark}>
        {done ? <Ionicons name="checkmark" size={16} color={Colors.gold} /> : active ? <VerifyingPulse size={14} /> : <View style={styles.stepDot} />}
      </View>
      <Text style={[styles.stepLabel, !done && !active && styles.stepLabelTodo]}>{label}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  scrollContent: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: Layout.gutter, paddingBottom: Spacing.md },
  preview: { marginBottom: Spacing.lg },
  textCenter: { textAlign: 'center' },
  lead: { marginTop: Spacing.sm, alignSelf: 'center', maxWidth: 320 },
  inputRow: { paddingHorizontal: Layout.gutter, paddingBottom: Layout.gutter },
  sheetGroupFirst: { marginTop: Spacing.sm },
  flex: { flex: 1 },
  header: { height: Layout.navBarHeight + Spacing.sm, paddingHorizontal: Spacing.sm, justifyContent: 'center' },
  close: { width: Layout.navBarHeight, height: Layout.navBarHeight, alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Layout.gutter, gap: Spacing.sm },
  title: { ...Type.title2, textAlign: 'center', marginTop: Spacing.md },
  body: { ...Type.subhead, textAlign: 'center', maxWidth: 320 },
  customInput: { minHeight: 44, paddingHorizontal: 12, borderRadius: Layout.tileRadius, backgroundColor: Colors.elevatedBg, color: Colors.white, fontSize: Type.body.fontSize },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md, gap: Spacing.xs },
  steps: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.xl, gap: Spacing.md },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepMark: { width: 20, alignItems: 'center' },
  stepDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: Colors.fill },
  stepLabel: { ...Type.subhead, color: Colors.white, flexShrink: 1 },
  stepLabelTodo: { color: Colors.labelSecondary },
  errorGroup: { alignSelf: 'stretch', marginTop: Spacing.md },
  addrBox: { alignSelf: 'stretch', marginTop: Spacing.md, padding: Layout.gutter, borderRadius: Layout.groupRadius, backgroundColor: Colors.groupedBg },
  addrLabel: { ...Type.footnote },
  addr: { ...Type.footnote, fontFamily: Fonts.mono, lineHeight: 20, color: Colors.white, marginTop: Spacing.xs },
  status: { ...Type.footnote, textAlign: 'center' },
  sheetNote: { ...Type.footnote, ...Type.num, textAlign: 'center', marginBottom: Spacing.sm },
  sheetWarn: { ...Type.footnote, color: Colors.warning, textAlign: 'center', marginBottom: Spacing.sm },
})
