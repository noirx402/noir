import { useEffect, useState, useCallback, useRef } from 'react'
import { View, Text, StyleSheet, ScrollView, RefreshControl, Linking } from 'react-native'
import { tagSummary } from '@/lib/nfcHardware'
import { popup } from '@/components/popup/Popup'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router'
import * as Haptics from 'expo-haptics'
import { useAppStore } from '@/store/useAppStore'
import { Keypair } from '@stellar/stellar-sdk/axios'
import { x402, limitsToSave, tokenLabel, defaultCardPolicy, CARD_LIMITS, DeviceOwnedByOtherWalletError, type CardTokenChoice } from '@/domain/x402'
import { getAutoApprove, setAutoApprove, relayConfigured, STROOPS, cardPin } from '@/services/paymentRelay'
import type { PinStatus } from '@/lib/cardPin'
import { Segmented } from '@/components/ui/Segmented'
import type { AgentWallet, OnChainAgentPolicy, AgentChainStatus } from '@/domain/x402'
import { usdStablecoins } from '@/domain/assets'
import { describeContractError } from '@/domain/contractErrors'
import { Colors, FontScaleCap, Layout, Spacing, Type } from '@/constants/theme'
import { Group, GroupControl, GroupRow, GroupValueRow } from '@/components/ui/List'
import { CardFace } from '@/components/ui/CardFace'
import { Toast } from '@/components/Toast'
import { TransactionItem } from '@/components/TransactionItem'
import { logger } from '@/lib/logger'
import { useHorizonPayments } from '@/hooks/useHorizonPayments'
import { ProcessingOverlay } from '@/components/flow/ProcessingOverlay'
import { openReceipt } from '@/lib/receipt'
import { formatAmount, formatLimit, shortAddress } from '@/lib/txFormat'
import { humanizeStellarError } from '@/lib/stellarErrors'
import { spendableBalance } from '@/lib/stellarAccount'
import { stellarService } from '@/services/stellar-service'
import { cardTotalCents } from '@/lib/cardBalances'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ErrorState } from '@/components/ui/ErrorState'
import { Button } from '@/components/Button'

function formatStroops(v: bigint): string {
  return (Number(v) / 10_000_000).toFixed(2)
}

function describeExpiry(expiresAt: bigint): string {
  if (expiresAt === 0n) return 'Never'
  const ms = Number(expiresAt) * 1000
  const label = new Date(ms).toLocaleDateString()
  return ms <= Date.now() ? `Expired ${label}` : label
}

/** Left in the card's account for fees when its spare XLM is returned. */
const KEEP_FEE_XLM = 1

/** The card is revoked on Stellar, but its agent's own XLM isn't back yet. */
class SweepFailedError extends Error {}

export function AgentDetailScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { id } = useLocalSearchParams<{ id: string }>()
  const { user, devices, transactions, removeDevice, network: storeNetwork } = useAppStore()
  const [agent, setAgent] = useState<AgentWallet | null>(null)
  const [toast, setToast] = useState<{ visible: boolean; type: 'success' | 'info' | 'error'; title: string; message?: string }>({
    visible: false, type: 'success', title: '',
  })
  const [escrowBalance, setEscrowBalance] = useState<bigint | null>(null)
  /** The card's token (escrow and limits are in it): USDC for new cards. Empty until known, never a guess. */
  const [unit, setUnit] = useState('')
  const [policy, setPolicy] = useState<OnChainAgentPolicy | null>(null)
  const [dailyLeft, setDailyLeft] = useState<{ remaining: bigint | null; resetsAt: Date | null } | null>(null)
  const [autoApprove, setAutoApproveState] = useState<bigint | null>(null)
  const [pinStatus, setPinStatus] = useState<PinStatus | null>(null)
  const [limitsBusy, setLimitsBusy] = useState<null | 'freeze' | 'save'>(null)

  const device = devices.find((d) => d.id === id) ?? null
  const agentTxs = transactions.filter((tx) => tx.deviceId === device?.deviceUidHash)
  // Real on-chain state from agent_registry — not just "we hold a local key".
  const [chainStatus, setChainStatus] = useState<AgentChainStatus | null>(null)
  const authorized = chainStatus === 'active'
  // Frozen from this phone: Unfreeze is the way back (it re-applies limits), not a bare Authorize.
  const [frozenByOwner, setFrozenByOwner] = useState(false)
  // Read again on return from the PIN screen.
  const deviceHash = device?.deviceUidHash
  useFocusEffect(useCallback(() => {
    if (deviceHash) cardPin.status(deviceHash).then(setPinStatus, () => setPinStatus(null))
  }, [deviceHash]))
  useEffect(() => {
    if (device) x402.isFrozen(device.deviceUidHash).then(setFrozenByOwner, () => {})
  }, [device, chainStatus])
  // Registered card with no agent policy on-chain: frozen by its owner (or not yet synced).
  const frozen = chainStatus === 'missing' && device?.status === 'active'
  const autoSyncTried = useRef(false)

  const loadAgent = async () => {
    if (!device) { setAgent(null); return }
    // Self-heal from the persisted device list first (fixes missing agent after login).
    try {
      await x402.syncAgentsFromDevices([{
        deviceUidHash: device.deviceUidHash,
        agentPublicKey: device.agentPublicKey,
        label: device.label,
        createdAt: device.createdAt,
      }])
    } catch { /* non-critical */ }
    // Resolve THIS device's own agent (multi-agent: one per card).
    let idx = await x402.getAgentIndexForDevice(device.deviceUidHash)
    if (idx == null) {
      // Fall back: match a live agent by the device's stored agentPublicKey.
      const all = await x402.listAgents()
      const match = all.find((a) => a.publicKey === device.agentPublicKey)
      // Agent 1 only for a card saved before cards recorded their agent key.
      idx = match?.index ?? (device.agentPublicKey ? null : 1)
    }
    const a = idx == null ? null : await x402.getAgent(idx)
    setAgent(a)

    // On-chain escrow balance + delegation policy. Simulated from the owner
    // wallet: a fresh agent account may not exist on-chain yet.
    const walletPub = user?.stellarPublicKey
    if (walletPub) {
      const [bal, pol, tok] = await Promise.allSettled([
        x402.getEscrowBalance(device.deviceUidHash, walletPub),
        x402.getAgentPolicy(device.deviceUidHash, walletPub),
        x402.cardToken(device.deviceUidHash, walletPub),
      ])
      if (tok.status === 'fulfilled') setUnit(tokenLabel(tok.value))
      if (bal.status === 'fulfilled') setEscrowBalance(bal.value)
      else logger.warn('escrow balance read failed:', bal.reason?.message)
      if (pol.status === 'fulfilled') setPolicy(pol.value)
      else logger.warn('agent policy read failed:', pol.reason?.message)
      const ap = a?.publicKey ?? device.agentPublicKey
      if (pol.status === 'fulfilled' && pol.value && ap) {
        x402.getDailyRemaining(device.deviceUidHash, ap, walletPub).then(setDailyLeft, () => setDailyLeft(null))
      } else setDailyLeft(null)
      setAutoApproveState(await getAutoApprove(device.deviceUidHash))

      const agentPub = a?.publicKey ?? device.agentPublicKey
      if (agentPub) {
        try {
          const status = await x402.getAgentChainStatus(device.deviceUidHash, agentPub, walletPub)
          setChainStatus(status)
          if (status === 'missing' && !autoSyncTried.current && !(await x402.isFrozen(device.deviceUidHash))) {
            autoSyncTried.current = true
            void autoRegister(agentPub)
          }
        } catch (e: any) {
          logger.warn('agent status read failed:', e?.message)
        }
      }
    }
  }

  // Auto-sync: a linked device whose agent is missing on-chain gets registered
  // without the user having to find and press "Register Now".
  const autoRegister = async (agentPub: string) => {
    if (!device) return
    setRegistering(true)
    try {
      const { walletService } = await import('@/services/wallet')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) return
      const [result] = await x402.syncAgentRegistrations({
        walletSecret: keys.stellarSecret,
        devices: [{ deviceUidHash: device.deviceUidHash, agentPublicKey: agentPub }],
      })
      if (result?.outcome === 'registered') {
        setChainStatus('active')
        setToast({ visible: true, type: 'success', title: 'Card authorized', message: 'Its agent is now registered on Stellar.' })
        await loadAgent()
      } else if (result?.outcome === 'failed' || result?.outcome === 'skipped') {
        logger.warn('agent auto-sync:', result.outcome, result.reason)
      }
    } catch (e: any) {
      logger.warn('agent auto-sync failed:', e?.message)
    } finally {
      setRegistering(false)
    }
  }

  useEffect(() => { loadAgent() }, [id])

  const [refreshing, setRefreshing] = useState(false)
  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await loadAgent()
    } finally {
      setRefreshing(false)
    }
  }, [])

  // Attempt on-chain registration in background if device isn't authorized yet
  const [registering, setRegistering] = useState(false)
  const handleRegister = useCallback(async () => {
    if (!device || registering) return
    setRegistering(true)
    try {
      const { walletService } = await import('@/services/wallet')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret || !keys.agentPublic) {
        setToast({ visible: true, type: 'error', title: 'No wallet keys', message: 'This phone has no keys for your wallet. Import it again, then retry.' })
        return
      }
      await x402.registerDeviceAndAgentOnChain({
        walletSecret: keys.stellarSecret,
        deviceHashHex: device.deviceUidHash,
        agentPublicKey: agent?.publicKey ?? device.agentPublicKey ?? keys.agentPublic,
      })
      await loadAgent()
      setToast({ visible: true, type: 'success', title: 'Card authorized', message: 'It can pay as soon as it has a balance.' })
    } catch (e: any) {
      // x402 already treats this card's own agent being registered as success.
      setToast({ visible: true, type: 'error', title: 'Couldn’t authorize the card', message: e instanceof DeviceOwnedByOtherWalletError ? e.message : describeContractError('agent_registry', e) })
    } finally {
      setRegistering(false)
    }
  }, [device, registering])

  const [removing, setRemoving] = useState(false)
  const handleRemoveDevice = useCallback(async () => {
    if (!device || removing) return
    setRemoving(true)
    try {
      const { walletService } = await import('@/services/wallet')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) throw new Error('No wallet configured')
      const mainWallet = Keypair.fromSecret(keys.stellarSecret).publicKey()

      // Never fall back to agent 1 here: retiring wipes keys, and those would be another card's.
      const idx = await x402.resolveAgentIndex(device.deviceUidHash, device.agentPublicKey)

      // 1. On-chain: revoke agent → return escrow → revoke device. Throws
      //    (and we stop here, keeping the device + agent keys) if any step
      //    fails, so escrow can never be stranded behind a deleted device.
      const unlinked = await x402.unlinkDevice({
        walletSecret: keys.stellarSecret,
        deviceHashHex: device.deviceUidHash,
        agentPublicKey: agent?.publicKey ?? device.agentPublicKey,
      })

      // 2. PERMANENT retire: sweep the agent wallet's own XLM back to the
      //    owner, wipe its keys, and retire its HD index. If the XLM couldn't
      //    be returned, stop: the card and its key stay, so it can be retried.
      if (idx != null) {
        const result = await x402.retireAgent(idx, mainWallet)
        if ('error' in result) {
          if (!('empty' in result && result.empty)) throw new SweepFailedError(result.error)
          logger.debug('Agent retire: nothing to return', result.error)
        }
      }

      // 3. Local cleanup.
      removeDevice(device.id)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      if (unlinked.sweptStroops > 0n) {
        popup.notice({
          title: 'Card revoked',
          message: 'The tap balance was returned to your main wallet.',
          tone: 'success',
          details: [{ label: 'Returned', value: `${formatStroops(unlinked.sweptStroops)} ${unit}`, emphasis: true }],
        })
      }
      router.replace('/(tabs)/pos')
    } catch (e: any) {
      logger.warn('unlinkDevice failed:', e?.message)
      setToast({
        visible: true,
        type: 'error',
        title: 'Couldn’t revoke the card',
        message: `${e instanceof SweepFailedError ? `Its XLM for fees couldn’t be returned yet: ${e.message}` : describeContractError('payment_escrow', e)} The card stays here until every step is done, so you can safely try again.`,
      })
    } finally {
      setRemoving(false)
    }
  }, [device, agent, removing, removeDevice, router, unit])

  /** Freeze (issue #H): revoke the agent on-chain so the next tap fails. The tap balance stays. */
  const handleFreeze = useCallback(async () => {
    if (!device || limitsBusy) return
    const ok = await popup.sign({
      title: `Freeze ${device.label}?`,
      message: 'Its agent is revoked on Stellar, so the next tap is refused. The tap balance stays on the card. Unfreeze any time.',
      icon: 'snow-outline',
      tone: 'danger',
      confirmLabel: 'Freeze card',
    })
    if (!ok) return
    setLimitsBusy('freeze')
    try {
      const { walletService } = await import('@/services/wallet')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) throw new Error('No wallet configured')
      await x402.freezeCard({ walletSecret: keys.stellarSecret, deviceHashHex: device.deviceUidHash })
      autoSyncTried.current = true // don't silently re-register a card the owner froze
      setChainStatus('missing')
      setPolicy(null)
      setToast({ visible: true, type: 'success', title: 'Card frozen', message: 'Stellar will refuse its next tap.' })
    } catch (e: any) {
      setToast({ visible: true, type: 'error', title: 'Couldn’t freeze the card', message: describeContractError('agent_registry', e) })
    } finally {
      setLimitsBusy(null)
    }
  }, [device, limitsBusy])

  const [dailyChoice, setDailyChoice] = useState<string>('keep')
  const [perChoice, setPerChoice] = useState<string>('keep')
  const [autoChoice, setAutoChoice] = useState<string>('keep')
  // Switching what the card pays with needs an empty tap balance (the
  // escrow holds one token); the new token starts on its default limits.
  // Same list as the link sheet: the verified dollar stablecoins, then XLM.
  const tokenChoices = usdStablecoins(storeNetwork === 'mainnet' ? 'mainnet' : 'testnet')
    .map((a) => ({ code: a.code, issuer: a.issuer as string | undefined }))
    .concat([{ code: 'XLM', issuer: undefined }])
  const [tokenChoice, setTokenChoice] = useState<string>('keep')
  const switching = tokenChoice !== 'keep' && tokenChoice !== unit
  const switchTo = tokenChoices.find((t) => t.code === tokenChoice)

  /** New limits (or unfreeze): revoke the current policy and register the new one. */
  const handleSaveLimits = useCallback(async () => {
    if (!device || limitsBusy) return
    const agentPub = agent?.publicKey ?? device.agentPublicKey
    if (!agentPub) return
    // Dollar stablecoins share the USDC limits; XLM has its own.
    const choice: CardTokenChoice = (switching ? tokenChoice : unit) === 'XLM' ? 'XLM' : 'USDC'
    const next = {
      ...limitsToSave({ policy, perChoice, dailyChoice, switching, defaults: CARD_LIMITS[choice] }),
      ...(switching && switchTo ? { token: defaultCardPolicy(switchTo.issuer ? { code: switchTo.code, issuer: switchTo.issuer } : 'XLM').token } : {}),
    }
    const shownUnit = switching ? tokenChoice : unit
    const ok = await popup.sign({
      title: frozen ? `Unfreeze ${device.label}?` : 'Save new limits?',
      message: 'Signs on Stellar. Taps are refused for the few seconds the limits are being replaced.',
      icon: 'shield-checkmark-outline',
      details: [
        ...(switching ? [{ label: 'Pays with', value: `${unit} → ${tokenChoice}` }] : []),
        { label: 'Per payment', value: next.maxAmountStroops === 0n ? 'No limit' : `${formatLimit(next.maxAmountStroops)} ${shownUnit}` },
        { label: 'Daily limit', value: next.dailyCapStroops ? `${formatLimit(next.dailyCapStroops)} ${shownUnit}` : 'None', emphasis: true },
      ],
      confirmLabel: frozen ? 'Unfreeze' : 'Save limits',
    })
    if (!ok) return
    setLimitsBusy('save')
    try {
      const { walletService } = await import('@/services/wallet')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) throw new Error('No wallet configured')
      await x402.setAgentPolicy({ walletSecret: keys.stellarSecret, deviceHashHex: device.deviceUidHash, agentPublicKey: agentPub, policy: next })
      if (autoChoice !== 'keep') await setAutoApprove(device.deviceUidHash, BigInt(autoChoice) * STROOPS)
      setDailyChoice('keep'); setAutoChoice('keep'); setTokenChoice('keep'); setPerChoice('keep')
      await loadAgent()
      setToast({ visible: true, type: 'success', title: frozen ? 'Card unfrozen' : 'Limits saved' })
    } catch (e: any) {
      setToast({ visible: true, type: 'error', title: 'Couldn’t save limits', message: describeContractError('agent_registry', e) })
    } finally {
      setLimitsBusy(null)
    }
  }, [device, agent, policy, dailyChoice, perChoice, autoChoice, tokenChoice, switching, unit, limitsBusy, frozen])

  const [withdrawing, setWithdrawing] = useState(false)
  const runWithdraw = useCallback(async (amountStroops: bigint) => {
    if (!device) return
    setWithdrawing(true)
    try {
      const { walletService } = await import('@/services/wallet')
      const keys = await walletService.loadKeys()
      if (!keys?.stellarSecret) throw new Error('No wallet configured')
      const hash = await x402.withdrawEscrow({
        walletSecret: keys.stellarSecret,
        deviceHashHex: device.deviceUidHash,
        amountStroops,
      })
      openReceipt(router, {
        title: 'Tap balance withdrawal',
        amountCents: Number(amountStroops / 100_000n),
        assetCode: unit,
        direction: 'in',
        status: 'confirmed',
        createdAt: new Date().toISOString(),
        hash,
        note: `Returned from ${device.label}'s tap balance to your main wallet`,
      }, 'push')
    } catch (e: any) {
      logger.warn('withdrawEscrow failed:', e?.message)
      setToast({ visible: true, type: 'error', title: 'Couldn’t withdraw', message: describeContractError('payment_escrow', e) })
    } finally {
      setWithdrawing(false)
    }
  }, [device, router, unit])

  const handleWithdraw = useCallback(() => {
    if (!device || withdrawing || !escrowBalance || escrowBalance <= 0n) return
    const amount = escrowBalance
    popup.sign({
      title: 'Withdraw tap balance?',
      message: 'Taps on this card stop until you add funds again.',
      icon: 'arrow-undo-outline',
      details: [
        { label: 'From', value: `${device.label} · tap balance` },
        { label: 'To', value: 'Main wallet' },
        { label: 'Amount', value: `${formatStroops(amount)} ${unit}`, emphasis: true },
      ],
      confirmLabel: 'Withdraw',
    }).then((ok) => { if (ok) runWithdraw(amount) })
  }, [device, withdrawing, escrowBalance, runWithdraw, unit])

  // XLM in the agent's own account only pays fees. Anything beyond that (say,
  // an older top-up) can go back without revoking the card.
  const [returningXlm, setReturningXlm] = useState(false)
  const handleReturnXlm = useCallback(async () => {
    if (!device || returningXlm) return
    const ok = await popup.sign({
      title: 'Return spare XLM?',
      message: `Moves this card’s XLM to your main wallet and leaves ${KEEP_FEE_XLM} XLM for network fees, plus the 1 XLM Stellar keeps in the account.`,
      icon: 'arrow-undo-outline',
      details: [
        { label: 'From', value: `${device.label} · XLM for fees` },
        { label: 'To', value: 'Main wallet' },
      ],
      confirmLabel: 'Return XLM',
    })
    if (!ok) return
    setReturningXlm(true)
    try {
      const idx = await x402.resolveAgentIndex(device.deviceUidHash, device.agentPublicKey)
      if (idx == null || !user?.stellarPublicKey) throw new Error('This card’s agent key isn’t on this phone.')
      const r = await x402.sweepAgentFunds(user.stellarPublicKey, idx, KEEP_FEE_XLM)
      if ('error' in r) throw Object.assign(new Error(r.error), { unconfirmedHash: r.unconfirmedHash })
      stellarService.invalidateBalance(user.stellarPublicKey)
      if (device.agentPublicKey) stellarService.invalidateBalance(device.agentPublicKey)
      setToast({ visible: true, type: 'success', title: 'XLM returned', message: 'It’s back in your main wallet.' })
      await loadAgentRef.current()
    } catch (e: any) {
      setToast(e?.unconfirmedHash
        ? { visible: true, type: 'info', title: 'Not confirmed yet', message: 'Stellar didn’t answer in time. Check your balance before you try again.' }
        : { visible: true, type: 'error', title: 'Couldn’t return the XLM', message: humanizeStellarError(e) })
    } finally {
      setReturningXlm(false)
    }
  }, [device, returningXlm, user?.stellarPublicKey])

  // Live: any payment touching the agent account (top-up, tap, payout)
  // refreshes balances without pull-to-refresh. Bursts are coalesced.
  const liveRefresh = useRef<ReturnType<typeof setTimeout> | null>(null)
  const loadAgentRef = useRef(loadAgent)
  loadAgentRef.current = loadAgent
  const liveStatus = useHorizonPayments(agent?.publicKey, () => {
    if (liveRefresh.current) clearTimeout(liveRefresh.current)
    liveRefresh.current = setTimeout(() => { loadAgentRef.current() }, 800)
  })
  useEffect(() => () => { if (liveRefresh.current) clearTimeout(liveRefresh.current) }, [])

  // One balance per card, in its own token, same as the Agents list and Dashboard.
  const limitUnit = switching ? tokenChoice : unit
  const totalCents = cardTotalCents({
    agentCents: agent && agent.balanceStroops !== null && escrowBalance !== null ? Math.round(agent.balanceStroops / 100_000) : null,
    tapCents: escrowBalance === null ? null : Number(escrowBalance / 100_000n),
    unit,
  })
  const balanceXlm = totalCents == null ? '—' : formatAmount(totalCents)
  const limitText = policy === null ? '—'
    : policy.maxAmountStroops === 0n ? 'No limit'
    : `${formatLimit(policy.maxAmountStroops)} ${unit}`
  const xlmOf = (v: bigint) => formatAmount(Number(v / 100_000n))
  const dailyText = policy === null ? '—' : policy.dailyCapStroops === 0n ? 'None' : `${formatLimit(policy.dailyCapStroops)} ${unit}`
  const leftText = !dailyLeft || dailyLeft.remaining === null ? null
    : `${xlmOf(dailyLeft.remaining)} ${unit} · resets ${dailyLeft.resetsAt?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) ?? ''}`
  const statusText = chainStatus === null ? 'Checking Stellar…'
    : authorized ? 'Authorized on Stellar'
    : chainStatus === 'expired' ? 'Authorization expired'
    : chainStatus === 'mismatch' ? 'Different agent on Stellar'
    : registering ? 'Syncing to Stellar…' : 'Not authorized'
  const statusColor = authorized ? Colors.success : chainStatus === null || registering ? Colors.labelSecondary : Colors.warning
  // Taps pay from the tap balance, so "Top up" adds to that. Fee XLM has its own row.
  const openFund = () => router.push({ pathname: '/agent-fund/[id]', params: { id: device!.id, mode: 'escrow' } })
  const openFees = () => router.push({ pathname: '/agent-fund/[id]', params: { id: device!.id, mode: 'topup' } })
  const agentXlm = (agent?.balanceStroops ?? 0) / 10_000_000
  const explorer = (pub: string) =>
    Linking.openURL(`https://stellar.expert/explorer/${storeNetwork === 'testnet' ? 'testnet' : 'public'}/account/${pub}`)

  if (!device) {
    return (
      <SafeAreaView style={styles.container}>
        <ScreenHeader title="Card" onBackPress={() => router.back()} />
        <ErrorState icon="search-outline" tone="neutral" title="Card not found" message="It may have been removed from this phone." primary={{ label: 'Back to agents', onPress: () => router.replace('/(tabs)/pos') }} />
      </SafeAreaView>
    )
  }

  const canReturnXlm = spendableBalance(agentXlm, 0, KEEP_FEE_XLM) >= 0.01
  const canWithdraw = !withdrawing && !!escrowBalance && escrowBalance > 0n

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader
        title={device.label}
        onBackPress={() => router.back()}
        rightAction={
          <View style={styles.live} accessible accessibilityLabel={liveStatus === 'live' ? 'Live updates on' : 'Live updates reconnecting'}>
            <View style={[styles.liveDot, { backgroundColor: liveStatus === 'live' ? Colors.success : Colors.labelTertiary }]} />
            <Text style={[styles.liveText, liveStatus === 'live' && { color: Colors.success }]} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.display}>{liveStatus === 'live' ? 'Live' : 'Sync'}</Text>
          </View>
        }
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: Math.max(insets.bottom + 16, 24) }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.gold} colors={[Colors.gold]} />}
      >
        {/* Wallet-style card: name, balance with its unit, on-chain status. */}
        <CardFace
          label={device.label}
          caption="Tap balance"
          amount={balanceXlm}
          unit={unit}
          status={statusText}
          statusColor={statusColor}
          style={styles.card}
        />
        {chainStatus === 'missing' && !registering && !frozenByOwner && (
          <Button label="Authorize on Stellar" onPress={handleRegister} fullWidth style={styles.authorize} />
        )}

        <View style={styles.quickRow}>
          <QuickAction icon="add" label="Top up" onPress={openFund} />
          <QuickAction icon="arrow-undo-outline" label={withdrawing ? 'Withdrawing…' : 'Withdraw'} onPress={handleWithdraw} disabled={!canWithdraw} />
          {authorized
            ? <QuickAction icon="snow-outline" label={limitsBusy === 'freeze' ? 'Freezing…' : 'Freeze'} onPress={handleFreeze} disabled={!!limitsBusy} />
            : frozen ? <QuickAction icon="sunny-outline" label={limitsBusy === 'save' ? 'Unfreezing…' : 'Unfreeze'} onPress={handleSaveLimits} disabled={!!limitsBusy} /> : null}
          {agent?.publicKey && <QuickAction icon="open-outline" label="Explorer" onPress={() => explorer(agent.publicKey)} />}
        </View>

        <Group header="Activity">
          {agentTxs.length === 0 ? (
            <Text style={styles.empty}>No payments yet. Tap this card on another phone running Noir to pay.</Text>
          ) : (
            <View style={styles.txs}>{agentTxs.map((tx) => <TransactionItem key={tx.id} transaction={tx} />)}</View>
          )}
        </Group>

        <Group header="Card">
          <GroupValueRow label="Status" value={device.status.charAt(0).toUpperCase() + device.status.slice(1)} valueStyle={{ color: device.status === 'active' ? Colors.success : Colors.warning }} />
          <GroupValueRow label="Agent" value={shortAddress(agent?.publicKey ?? device.agentPublicKey) || 'None'} mono />
          <GroupValueRow label="Tag" value={tagSummary(device.tagModel)} />
          <GroupValueRow label="Linked" value={new Date(device.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} last={!device.lastTapAt} />
          {device.lastTapAt && <GroupValueRow label="Last tap" value={new Date(device.lastTapAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} last />}
        </Group>

        {agent && (
          <Group header="Network fees" footer="Taps pay from the tap balance. This XLM only pays Stellar’s network fees, and Stellar keeps 1 XLM of it in the card’s account.">
            <GroupRow icon="flash-outline" title="XLM for fees" subtitle="Add more" value={agent?.balanceStroops == null ? '—' : `${formatAmount(Math.floor(agentXlm * 100))} XLM`} chevron onPress={openFees} last={!canReturnXlm} />
            {canReturnXlm && (
              <GroupRow icon="arrow-undo-outline" title={returningXlm ? 'Returning…' : 'Return spare XLM'} subtitle="To your main wallet" chevron last onPress={returningXlm ? undefined : handleReturnXlm} />
            )}
          </Group>
        )}

        {device.agentPublicKey && (
          <Group
            header="Card PIN"
            footer={pinStatus?.locked
              ? 'Locked after too many wrong PINs. Nothing was paid. Set a new PIN to use the card again.'
              : pinStatus?.set
                ? 'Whoever taps this card types its PIN on the phone they tap, like a debit card at a shop. This phone checks it and pays.'
                : 'Without a PIN, you approve each tap on another phone here. With one, the right PIN pays on its own.'}
          >
            <GroupRow
              icon={pinStatus?.locked ? 'lock-closed' : 'keypad-outline'}
              title={pinStatus?.set ? 'Change PIN' : 'Set a PIN'}
              value={pinStatus == null ? '—' : pinStatus.locked ? 'Locked' : pinStatus.set ? 'On' : 'Not set'}
              chevron
              last
              onPress={() => router.push({ pathname: '/card-pin/[id]', params: { id: device.id } })}
            />
          </Group>
        )}

        <Group header="Spending limits">
          <GroupValueRow label="Per payment" value={limitText} />
          <GroupValueRow label="Daily limit" value={dailyText} />
          {leftText && <GroupValueRow label="Left today" value={leftText} />}
          {relayConfigured() && (
            <GroupValueRow label="Auto-approve" value={autoApprove === null ? '—' : autoApprove === 0n ? 'Always ask' : `Up to ${xlmOf(autoApprove)} ${unit}`} />
          )}
          <GroupValueRow label="Works until" value={policy && policy.expiresAt !== 0n ? describeExpiry(policy.expiresAt) : 'You revoke it'} last={!relayConfigured()} />
          {relayConfigured() && (
            <GroupRow icon="shield-checkmark-outline" title="NTAG 424 tap proof" chevron last onPress={() => router.push({ pathname: '/card-proof/[id]', params: { id: device.id } })} />
          )}
        </Group>

        {(authorized || frozen) && (
          <>
            <Group
              header={frozen ? 'Unfreeze with limits' : 'Change limits'}
              footer={`When this card is tapped on another phone, you approve the payment here. Up to the amount you pay without asking, a verified NTAG 424 tap to someone you’ve paid before goes through at once. Stellar enforces the limits.${escrowBalance === 0n ? ' You can switch the token because the tap balance is empty.' : ''}`}
            >
              {escrowBalance === 0n && (
                <GroupControl label="Pays with" value={tokenChoice === 'keep' ? unit : tokenChoice}>
                  <Segmented
                    value={tokenChoice === 'keep' ? unit : tokenChoice}
                    // Limits picked for one token make no sense in the other.
                    onChange={(v) => { setTokenChoice(v); setPerChoice('keep'); setDailyChoice('keep') }}
                    options={[...(tokenChoices.some((t) => t.code === unit) ? [] : [{ code: unit }]), ...tokenChoices].map((t) => ({ value: t.code, label: t.code }))}
                  />
                </GroupControl>
              )}
              <GroupControl label="Most per payment" value={perChoice === 'keep' ? (policy ? (policy.maxAmountStroops === 0n ? 'No limit' : `${formatLimit(policy.maxAmountStroops)} ${unit}`) : '—') : `${Number(perChoice).toLocaleString()} ${switching ? tokenChoice : unit}`}>
                <Segmented
                  value={perChoice}
                  onChange={setPerChoice}
                  options={[{ value: 'keep', label: 'Keep' }, ...(limitUnit === 'XLM' ? [100, 250, 500, 1_000] : [25, 50, 100, 250]).map((v) => ({ value: String(v), label: v.toLocaleString() }))]}
                />
              </GroupControl>
              <GroupControl label="Daily limit" value={dailyChoice === 'keep' ? (policy ? (policy.dailyCapStroops === 0n ? 'None' : `${formatLimit(policy.dailyCapStroops)} ${unit}`) : '—') : dailyChoice === '0' ? 'None' : `${Number(dailyChoice).toLocaleString()} ${switching ? tokenChoice : unit}`} last={!relayConfigured()}>
                <Segmented
                  value={dailyChoice}
                  onChange={setDailyChoice}
                  options={[{ value: 'keep', label: 'Keep' }, { value: '0', label: 'None' }, ...(limitUnit === 'XLM' ? [500, 1_000, 2_500] : [100, 250, 500]).map((v) => ({ value: String(v), label: v.toLocaleString() }))]}
                />
              </GroupControl>
              {relayConfigured() && (
                <GroupControl label="Pay without asking, up to" value={autoChoice === 'keep' ? (autoApprove === null ? '—' : autoApprove === 0n ? 'Always ask' : `${xlmOf(autoApprove)} ${unit}`) : autoChoice === '0' ? 'Always ask' : `${autoChoice} ${unit}`} last>
                  <Segmented
                    value={autoChoice}
                    onChange={setAutoChoice}
                    options={[{ value: 'keep', label: 'Keep' }, { value: '0', label: 'Ask' }, { value: '5', label: '5' }, { value: '20', label: '20' }, { value: '50', label: '50' }]}
                  />
                </GroupControl>
              )}
            </Group>
            <Button
              label={frozen ? 'Unfreeze with these limits' : 'Save limits'}
              fullWidth
              style={styles.saveLimits}
              onPress={handleSaveLimits}
              disabled={!!limitsBusy || (!frozen && !switching && perChoice === 'keep' && dailyChoice === 'keep' && autoChoice === 'keep')}
              loading={limitsBusy === 'save'}
            />
          </>
        )}

        <Group style={styles.revoke}>
          <GroupRow
            icon="trash-outline"
            iconColor={Colors.danger}
            title={removing ? 'Revoking…' : 'Revoke card'}
            titleColor={Colors.danger}
            last
            onPress={removing ? undefined : () =>
              popup.sign({
                title: `Revoke ${device.label}?`,
                message: 'Its agent stops working for good. Its tap balance and agent XLM return to your main wallet.',
                icon: 'trash-outline',
                tone: 'danger',
                confirmLabel: 'Revoke card',
              }).then((ok) => { if (ok) handleRemoveDevice() })
            }
          />
        </Group>
      </ScrollView>

      <ProcessingOverlay
        visible={withdrawing || removing}
        title={removing ? 'Revoking card' : 'Withdrawing tap balance'}
        subtitle={removing ? 'Revoking the agent and returning all funds to your main wallet.' : `Returning ${unit} from escrow to your main wallet.`}
      />

      <Toast
        visible={toast.visible}
        type={toast.type}
        title={toast.title}
        message={toast.message}
        onDismiss={() => setToast((prev) => ({ ...prev, visible: false }))}
      />
    </SafeAreaView>
  )
}

function QuickAction({ icon, label, onPress, disabled }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <PressableScale style={[styles.quick, disabled && styles.dimmed]} onPress={onPress} disabled={disabled} pressedScale={0.95} accessibilityRole="button" accessibilityLabel={label}>
      <View style={styles.quickDisc}><Ionicons name={icon} size={22} color={Colors.goldText} /></View>
      <Text style={styles.quickLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={1.3}>{label}</Text>
    </PressableScale>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: Layout.gutter },
  live: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, paddingRight: Spacing.sm },
  liveDot: { width: 6, height: 6, borderRadius: 3 },
  liveText: { ...Type.footnote },
  card: { marginTop: Spacing.sm },
  authorize: { marginTop: Spacing.md },
  // Up to four actions share the row evenly, so it fits a 360 dp phone.
  quickRow: { flexDirection: 'row', justifyContent: 'center', paddingTop: Spacing.lg },
  quick: { flex: 1, maxWidth: 88, alignItems: 'center', gap: Spacing.sm },
  quickDisc: { width: 48, height: 48, borderRadius: 24, backgroundColor: Colors.goldTint, alignItems: 'center', justifyContent: 'center' },
  quickLabel: { ...Type.caption1, color: Colors.white, textAlign: 'center', paddingHorizontal: 2 },
  dimmed: { opacity: 0.4 },
  empty: { ...Type.subhead, padding: Layout.gutter },
  txs: { paddingHorizontal: Layout.gutter },
  saveLimits: { marginTop: Spacing.md },
  revoke: { marginTop: Spacing.xl },
})
