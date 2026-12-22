import { colorWithOpacity } from '@/constants/designTokens'
import { useState, useEffect, useRef, Fragment } from 'react'
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  Animated,
  Easing,
  Linking,
  ScrollView,
  useWindowDimensions,
} from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { NfcScanPulse } from '@/components/brand/NfcScanPulse'
import { VerifyingPulse } from '@/components/brand/VerifyingPulse'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { sha256 } from '@noble/hashes/sha2.js'
import { Buffer } from 'buffer'
import { nfcUnavailableCopy } from '@/lib/nfcAvailability'
import { useNfc } from '@/hooks/useNfc'
import { useAppStore } from '@/store/useAppStore'
import { Colors, Spacing, FontSize, FontWeight, BorderRadius, Fonts, Gradient, Layout, Type } from '@/constants/theme'
import { Group, GroupControl, GroupRow, GroupValueRow } from '@/components/ui/List'
import { CardFace } from '@/components/ui/CardFace'
import { Segmented } from '@/components/ui/Segmented'
import { AgentIntro, agentIntroSeen } from '@/components/flow/AgentIntro'
import { Sheet } from '@/components/popup/Popup'
import { Button } from '@/components/Button'
import { NoirLogo } from '@/components/brand/NoirLogo'
import { x402, defaultCardPolicy, buildAgentPolicy, CARD_LIMITS, type CardTokenChoice, DeviceOwnedByOtherWalletError, type DeviceOwnership } from '@/domain/x402'
import { walletService } from '@/services/wallet'
import { stellarService } from '@/services/stellar-service'
import { AppConfig } from '@/constants/config'
import { Device } from '@/types'
import { useRouter } from 'expo-router'
import { logger } from '@/lib/logger'
import * as ClipboardX from 'expo-clipboard'
import { ErrorState, NetworkTag } from '@/components/ui/ErrorState'
import { KeyValueRow, TextAction } from '@/components/ui/List'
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

// Agent policy presets passed to agent_registry.register_agent.
// Per-payment cap in XLM (0 = no cap) and authorization lifetime in days (0 = never expires).
const SPEND_LIMITS = [
  { label: 'No cap', value: 0 },
  { label: '10 XLM', value: 10 },
  { label: '25 XLM', value: 25 },
  { label: '50 XLM', value: 50 },
  { label: '100 XLM', value: 100 },
]
const EXPIRY_OPTIONS = [
  { label: 'Never', value: 0 },
  { label: '7 days', value: 7 },
  { label: '30 days', value: 30 },
  { label: '90 days', value: 90 },
]
const OTHER = 'Other'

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
    return { kind: 'lowBalance' as const, icon: 'wallet-outline' as const, title: 'Not enough XLM', body: 'Add a little XLM to cover the network fee and the card’s reserve, then try again.', raw: msg }
  }
  if (/timed out|network|fetch|unreachable/i.test(msg)) {
    return { kind: 'offline' as const, icon: 'cloud-offline-outline' as const, title: 'Stellar didn’t respond', body: 'Check your connection and try again. Nothing was sent and nothing was charged.', raw: msg }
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
  return { kind: 'generic' as const, icon: 'alert-circle-outline' as const, title: 'Couldn’t link the card', body: 'Something went wrong while registering. Nothing was charged — you can safely try again.', raw: msg }
}

export function DeviceProvisioningScreen() {
  const router = useRouter()
  const { width: screenW, height: screenH } = useWindowDimensions()
  // Illustrations scale with the phone: ~200 on a 390 dp phone, smaller on 360.
  const artSize = Math.round(Math.min(200, screenW * 0.5))
  const { isSupported, unavailableReason, isEnabled, lastTag, error, scanTag, goToNfcSettings, clearTag } = useNfc()
  const { user, addDevice, network } = useAppStore()
  const [step, setStep] = useState<Step>('intro')
  // What the card holds and pays with. USDC by default: it is what QR and
  // shop payments are priced in. XLM stays available.
  const [cardToken, setCardToken] = useState<CardTokenChoice>('USDC')
  // The limits the owner signs; they start at the token's defaults.
  const [perPayment, setPerPayment] = useState<number>(CARD_LIMITS.USDC.perPayment)
  const [daily, setDaily] = useState<number>(CARD_LIMITS.USDC.daily)
  const chooseToken = (t: CardTokenChoice) => { setCardToken(t); setPerPayment(CARD_LIMITS[t].perPayment); setDaily(CARD_LIMITS[t].daily) }
  // The card-agent explainer: shown before the first link, reopenable.
  const [showIntro, setShowIntro] = useState(false)
  useEffect(() => { agentIntroSeen().then((seen) => { if (!seen) setShowIntro(true) }).catch(() => {}) }, [])
  const [label, setLabel] = useState('')
  const [customName, setCustomName] = useState('')
  const previewLabel = (label === OTHER ? customName.trim() : label) || `${user?.displayName || 'My'} Card`
  const [agentCreated, setAgentCreated] = useState(false)

  const [displayLabel, setDisplayLabel] = useState('')
  const [agentPubKey, setAgentPubKey] = useState('')
  const [tagUid, setTagUid] = useState('')
  const [tagModel, setTagModel] = useState<TagModel | undefined>(undefined)
  const [statusMessage, setStatusMessage] = useState('')
  const [registerError, setRegisterError] = useState('')
  const [balanceXlm, setBalanceXlm] = useState<string | null>(null)
  const [funding, setFunding] = useState(false)
  const [tagHash, setTagHash] = useState('')
  const [ownership, setOwnership] = useState<DeviceOwnership | null>(null)
  const [phase, setPhase] = useState<Phase>('keys')
  const [showErrorDetail, setShowErrorDetail] = useState(false)
  const inputRef = useRef<TextInput>(null)
  const pulse = useState(new Animated.Value(1))[0]
  const spin = useState(new Animated.Value(0))[0]
  const spinner = spin.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  })

  const FRIENDBOT_URL = stellarService.networkName === 'testnet'
    ? `https://friendbot-testnet.stellar.org`
    : null

  useEffect(() => {
    // 'checking' used to drive this too, but it no longer renders anything
    // tied to pulse/spin — both spots now use the reanimated VerifyingPulse.
    if (step === 'scanning' || step === 'registering') {
      const anim = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 0.6, duration: 1000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 1, duration: 1000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ]),
      )
      const spinAnim = Animated.loop(
        Animated.timing(spin, { toValue: 1, duration: 1500, easing: Easing.linear, useNativeDriver: true }),
      )
      anim.start()
      if (step === 'registering') spinAnim.start()
      return () => { anim.stop(); spinAnim.stop() }
    }
  }, [step])

  useEffect(() => {
    if (step !== 'confirm' || !user?.stellarPublicKey) return
    ;(async () => {
      const funded = await stellarService.accountExists(user.stellarPublicKey)
      if (!funded) {
        setFunding(true)
        setBalanceXlm('Funding...')
        const ok = await stellarService.fundAccount(user.stellarPublicKey, 3)
        if (ok) {
          await stellarService.waitForAccount(user.stellarPublicKey)
        }
        setFunding(false)
      }
      try {
        const bal = await stellarService.getBalance(user.stellarPublicKey)
        setBalanceXlm(bal.xlm.toFixed(2))
      } catch {
        setBalanceXlm('—')
      }
    })()
  }, [step, user?.stellarPublicKey])

  const handleScan = async () => {
    setStep('scanning')
    try {
      const tag = await scanTag()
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
          setOwnership(owned)
          if (owned.status === 'other') { setStep('owned_other'); return }
          if (owned.status === 'mine') { setStep('already_linked'); return }
        } catch (e: any) {
          // Lookup failure is non-fatal: registerDeviceAndAgentOnChain re-checks.
          logger.warn('[provision] ownership check failed, continuing:', e?.message)
        }
      }
      setStep('confirm')
    } catch {
      setStep('error')
    }
  }

  const handleRegister = async () => {
    setStep('registering')
    setRegisterError('')
    setShowErrorDetail(false)
    setPhase('keys')

    try {
      setStatusMessage('Loading wallet keys...')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) {
        setStep('error')
        setRegisterError('No wallet loaded.')
        return
      }

      setStatusMessage('Hashing device UID...')
      const hashHex = tagHash || hashTagUid(tagUid)

      // Each NFC card gets its OWN agent (independent balance + budget).
      // If this device hash already has an agent (re-provisioning), reuse it;
      // otherwise allocate a fresh HD-derived agent index.
      setPhase('agent')
      setStatusMessage('Creating agent for this card...')
      let _agentPubKey: string
      try {
        const existingIdx = await x402.getAgentIndexForDevice(hashHex)
        if (existingIdx != null) {
          const existing = await x402.getAgent(existingIdx)
          _agentPubKey = existing?.publicKey ?? keys.agentPublic
        } else {
          const fresh = await x402.createAgent({ label: displayLabel, deviceHash: hashHex })
          _agentPubKey = fresh.publicKey
        }
      } catch (e: any) {
        logger.warn('agent creation failed, falling back to legacy agent:', e?.message)
        _agentPubKey = keys.agentPublic
      }
      setAgentPubKey(_agentPubKey)
      setAgentCreated(true)

      if (!_agentPubKey) {
        setStep('error')
        setRegisterError('No agent public key — wallet may be uninitialized.')
        return
      }

      // ── Register device + agent sharing one Horizon account load ──
      setPhase('chain')
      setStatusMessage('Registering device and agent on Stellar...')
      try {
        // Already-registered is handled inside; anything else (incl.
        // agent_registry InvalidPolicy) must surface as an error.
        await x402.registerDeviceAndAgentOnChain({
          walletSecret: keys.stellarSecret,
          deviceHashHex: hashHex,
          agentPublicKey: _agentPubKey,
          policy: { ...buildAgentPolicy({ maxAmountXlm: perPayment, dailyXlm: daily, expiryDays: 0 }), token: defaultCardPolicy(cardToken).token },
        })
      } catch (e: any) {
        if (e instanceof DeviceOwnedByOtherWalletError) {
          setOwnership({ status: 'other', owner: e.owner, agent: '', createdAt: e.createdAt, active: true })
          setStep('owned_other')
          return
        }
        throw e
      }

      setStatusMessage('Confirmed on-chain!')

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
    setStatusMessage('Funding wallet via Friendbot...')
    const ok = await stellarService.fundAccount(pk, 5)
    if (ok) {
      await stellarService.waitForAccount(pk)
      try {
        const bal = await stellarService.getBalance(pk)
        setBalanceXlm(bal.xlm.toFixed(2))
      } catch {
        setBalanceXlm('—')
      }
      setStatusMessage('Wallet funded!')
    } else {
      setStatusMessage('Funding failed — check network connection')
    }
  }

  const reset = () => {
    setStep('intro')
    setDisplayLabel('')
    setAgentPubKey('')
    setTagUid('')
    setTagModel(undefined)
    setStatusMessage('')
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
        <ScrollView style={styles.flex} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {/* Live preview of the card being linked, Wallet style. */}
          <CardFace label={previewLabel} caption="Tap to pay" status="Ready to link" maxWidth={320} style={styles.preview} />
          <Text style={[Type.title2, styles.textCenter]} accessibilityRole="header">Link a card</Text>
          <Text style={[Type.subhead, styles.textCenter, styles.lead]}>Any NFC card or sticker works. Give it a name, then tap it on your phone.</Text>
          <Group header="Name">
            {[...LABELS, OTHER].map((l, i, all) => (
              <GroupRow
                key={l}
                title={l === OTHER ? 'Other…' : l}
                right={label === l ? <Ionicons name="checkmark" size={20} color={Colors.gold} /> : undefined}
                last={i === all.length - 1 && label !== OTHER}
                onPress={() => { setLabel(l); setCustomName(''); if (l === OTHER) setTimeout(() => inputRef.current?.focus(), 50) }}
                accessibilityLabel={`${l === OTHER ? 'Other name' : l}${label === l ? ', selected' : ''}`}
              />
            ))}
            {label === OTHER && (
              <View style={styles.inputRow}>
                <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold} ref={inputRef} style={styles.customInput} placeholder="Card name" placeholderTextColor={Colors.labelTertiary} value={customName} onChangeText={setCustomName} maxLength={32} accessibilityLabel="Card name" returnKeyType="done" />
              </View>
            )}
          </Group>
        </ScrollView>
        <View style={styles.footer}>
          <Button label="Scan card" icon="radio" onPress={handleScan} fullWidth />
          <TextAction label="How card agents work" icon="information-circle-outline" color={Colors.mutedWhite} onPress={() => setShowIntro(true)} />
        </View>
      </>
    )
  } else if (step === 'scanning' || step === 'checking') {
    content = (
      <>
        <View style={styles.center}>
          {step === 'scanning' ? <NfcScanPulse size={artSize} /> : <VerifyingPulse size={Math.round(artSize * 0.8)} />}
          <Text style={styles.title}>{step === 'scanning' ? 'Hold your card to the phone' : 'Checking the card'}</Text>
          <Text style={styles.body}>{step === 'scanning' ? 'Back of the phone, near the camera' : 'Making sure it isn’t linked to another wallet'}</Text>
        </View>
        <View style={styles.footer}><Button label="Cancel" variant="secondary" onPress={reset} fullWidth /></View>
      </>
    )
  } else if (step === 'confirm') {
    content = (
      <View style={styles.center}>
        <Ionicons name="checkmark-circle" size={56} color={Colors.success} />
        <Text style={styles.title}>Card read</Text>
        <Text style={styles.body}>{tagSummary(tagModel)}</Text>
      </View>
    )
  } else if (step === 'registering') {
    content = (
      <>
        <View style={styles.center}>
          <VerifyingPulse size={Math.round(artSize * 0.75)} />
          <Text style={styles.title}>Linking {displayLabel || 'your card'}</Text>
          {!!statusMessage && <Text style={styles.body}>{statusMessage}</Text>}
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
          <CardFace label={displayLabel || 'Your card'} caption="Tap to pay" status={agentCreated ? 'Linked · agent ready' : 'Linked on Stellar'} statusColor={Colors.success} maxWidth={320} />
          <Text style={styles.title} accessibilityRole="header">Card linked</Text>
          <Text style={styles.body}>{displayLabel} is registered on Stellar{agentCreated ? ' and its agent is ready' : ''}. Top it up to start tapping.</Text>
        </View>
        <View style={styles.footer}>
          <Button label="Top up card" onPress={() => { const id = tagHash; reset(); router.replace(id ? `/agent-fund/${id}` : '/(tabs)/pos') }} fullWidth />
          <TextAction label="Done" color={Colors.white} onPress={() => { reset(); router.replace('/(tabs)/pos') }} />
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
        secondary={{ label: 'View owner on explorer', color: Colors.gold, onPress: () => Linking.openURL(`https://stellar.expert/explorer/${onMainnet ? 'public' : 'testnet'}/account/${ownership.owner}`) }}
      >
        <View style={styles.kvWrap}>
          <KeyValueRow label="Owner" value={short(ownership.owner)} mono />
          <KeyValueRow label="Linked" value={formatSecs(ownership.createdAt)} last />
        </View>
      </ErrorState>
    )
  } else if (step === 'already_linked') {
    content = (
      <ErrorState icon="checkmark-circle-outline" tone="success" title="Already linked to you" message={`${displayLabel || 'This card'} is already one of your cards. Nothing to do.`}
        primary={{ label: 'View my cards', onPress: () => { reset(); router.push('/(tabs)/pos') } }}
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
          secondary={{ label: 'Show QR code', color: Colors.white, onPress: () => router.push('/receive') }}>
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
        secondary={k === 'tagRead' ? { label: 'Cancel', onPress: close, color: Colors.white } : undefined} />
    }
  }

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.header}>
        {step !== 'registering' && (
          <PressableScale onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={26} color={Colors.white} />
          </PressableScale>
        )}
      </View>
      <View style={styles.flex}>{content}</View>

      <Sheet
        visible={step === 'confirm'}
        onClose={reset}
        title={`Link ${displayLabel}`}
        subtitle="Sign once to link it. It works until you revoke it."
        footer={
          <>
            {balanceXlm === '0' && <Text style={styles.sheetWarn}>Your wallet has no XLM yet — add some before linking.</Text>}
            <Button
              label={funding ? 'Funding…' : balanceXlm === '0' ? 'No XLM to sign with' : 'Sign & link'}
              icon="finger-print-outline"
              onPress={handleRegister}
              disabled={balanceXlm === '0' || funding}
              fullWidth
            />
          </>
        }
      >
        {/* Scrolls when a small phone or a large font makes the sheet taller than the screen. */}
        <ScrollView style={{ maxHeight: Math.round(screenH * 0.5) }} bounces={false} showsVerticalScrollIndicator={false}>
          <Group raised style={styles.sheetGroupFirst}>
            <GroupValueRow label="Card" value={displayLabel} />
            <GroupControl label="Card pays with" value={cardToken === 'USDC' ? 'USD Coin' : 'Stellar Lumens'} last>
              <Segmented
                value={cardToken}
                options={[{ value: 'USDC', label: 'USDC' }, { value: 'XLM', label: 'XLM' }]}
                onChange={chooseToken}
              />
            </GroupControl>
          </Group>
          <Group raised header="Limits" footer="Enforced on Stellar. You can change them anytime on the card’s page.">
            <GroupControl label="Most per payment" value={`${perPayment.toLocaleString()} ${cardToken}`}>
              <Segmented
                value={String(perPayment)}
                options={LIMIT_PRESETS[cardToken].perPayment.map((v) => ({ value: String(v), label: v.toLocaleString() }))}
                onChange={(v) => { const n = Number(v); setPerPayment(n); if (n > daily) setDaily(n) }}
              />
            </GroupControl>
            <GroupControl label="Most per day" value={`${daily.toLocaleString()} ${cardToken}`} last>
              <Segmented
                value={String(daily)}
                options={LIMIT_PRESETS[cardToken].daily.map((v) => ({ value: String(v), label: v.toLocaleString() }))}
                onChange={(v) => { const n = Number(v); setDaily(n); if (perPayment > n) setPerPayment(n) }}
              />
            </GroupControl>
          </Group>
          <Group raised>
            <GroupValueRow label="Network fee" value={`~0.001 XLM · ${onMainnet ? 'Mainnet' : 'Testnet'}`} last />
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
  scrollContent: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: Layout.gutter, paddingVertical: 16 },
  preview: { marginBottom: 24 },
  textCenter: { textAlign: 'center' },
  lead: { marginTop: 8, alignSelf: 'center', maxWidth: 320 },
  inputRow: { paddingHorizontal: 16, paddingBottom: 12 },
  sheetGroupFirst: { marginTop: 0 },
  flex: { flex: 1 },
  header: { height: 56, paddingHorizontal: Spacing.md, justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Layout.gutter, gap: 10 },
  title: { ...Type.title2, textAlign: 'center', marginTop: 12 },
  body: { fontSize: 15, color: Colors.labelSecondary, textAlign: 'center', lineHeight: 20, maxWidth: 320 },
  customInput: { height: 44, paddingHorizontal: 12, borderRadius: 10, backgroundColor: Colors.elevatedBg, color: Colors.white, fontSize: 17 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.md, paddingBottom: Spacing.lg, gap: 4 },
  steps: { paddingHorizontal: 32, paddingBottom: Spacing.xl, gap: 18 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stepMark: { width: 18, alignItems: 'center' },
  stepDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: Colors.borderGrey },
  stepLabel: { fontSize: FontSize.md - 1, color: Colors.white, fontWeight: FontWeight.medium },
  stepLabelTodo: { color: Colors.mutedWhite },
  kvWrap: { alignSelf: 'stretch', marginTop: Spacing.sm },
  addrBox: { alignSelf: 'stretch', marginTop: Spacing.md, padding: 14, borderRadius: 14, backgroundColor: Colors.midGrey },
  addrLabel: { fontSize: FontSize.xs, color: Colors.mutedWhite },
  addr: { fontFamily: Fonts.mono, fontSize: FontSize.sm - 1, lineHeight: 20, color: Colors.white, marginTop: 4 },
  status: { fontSize: FontSize.sm - 1, color: Colors.gold, marginTop: 6 },
  sheetWarn: { fontSize: FontSize.sm - 1, color: Colors.warning, textAlign: 'center', marginBottom: Spacing.sm },
})
