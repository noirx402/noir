import { memo, useCallback, useState, ReactNode, useRef, useEffect } from 'react'
import { TokenIcon } from '@/components/TokenIcon'
import { View, Text, StyleSheet, ScrollView, RefreshControl, TextInput, useWindowDimensions } from 'react-native'
import { popup, Dialog } from '@/components/popup/Popup'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import * as Clipboard from 'expo-clipboard'
import { useToast } from '@/components/ToastProvider'
import { useRouter } from 'expo-router'
import { useFocusEffect } from 'expo-router'
import { useAppStore } from '@/store/useAppStore'
import { knownAsset } from '@/domain/assets'
import { mergeHistory } from '@/lib/localTx'
import { fundNewAccount, useFunding } from '@/lib/testnetFunding'
import { TestnetFaucetBanner } from '@/components/TestnetFaucetBanner'
import { SkeletonLoader } from '@/components/SkeletonLoader'
import { EmptyState } from '@/components/EmptyState'
import { PressableScale } from '@/components/brand/PressableScale'
import { TapGlyph } from '@/components/brand/BrandGlyph'
import { Colors, Spacing, Fonts, Type, Layout, FontScaleCap } from '@/constants/theme'
import { ListSection, ListRow } from '@/components/ui/List'
import { Segmented } from '@/components/ui/Segmented'
import { stellarService } from '@/services/stellar-service'
import { Transaction } from '@/types'
import { isIncomingTx, isSwapTx, formatSignedAmount, formatSwapPair, formatSwapSpent, txTitle } from '@/lib/txFormat'
import { formatListAmount, shortWhen, txCounterparty } from '@/components/ui/format'
import { NetworkPicker } from '@/components/NetworkPicker'
import { WalletSwitcher } from '@/components/WalletSwitcher'
import { spendableBalance } from '@/lib/stellarAccount'
import { cardTotalCents, cardTotalsByUnit, formatCardTotals, loadCardBalances, type CardBalance } from '@/lib/cardBalances'


const DEVICE_STATUS: Record<string, { color: string; label: string }> = {
  active: { color: Colors.success, label: 'Active' },
  frozen: { color: Colors.warning, label: 'Frozen' },
  lost: { color: Colors.danger, label: 'Lost' },
  deactivated: { color: Colors.mutedWhite, label: 'Deactivated' },
}
const DEVICE_STATUS_FALLBACK = { color: Colors.mutedWhite, label: 'Unknown' }

/** Which of the dashboard's three independent data sources failed on the last refresh. */
interface SourceFlags {
  /** Backend transaction history. */
  history: boolean
  /** Horizon transaction history. */
  chainHistory: boolean
  /** On-chain XLM balance — the only one the user can be materially misled by. */
  balance: boolean
}

/** "just now" / "3m ago" / "2h ago", for the balance freshness line. */
export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (seconds < 45) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export function DashboardScreen() {
  const router = useRouter()
  const toast = useToast()
  const insets = useSafeAreaInsets()
  const { width: windowWidth } = useWindowDimensions()
  // Five quick actions share the row evenly; narrow phones (≤ 375dp, e.g. a
  // 360dp Realme) get smaller discs so nothing is clipped at the edges.
  const discSize = windowWidth < 380 ? 48 : 52
  const { user, balance, devices, transactions, setTransactions, setBalance, network: storeNetwork, updateDevice } = useAppStore()
  const [refreshing, setRefreshing] = useState(false)
  const [renameTarget, setRenameTarget] = useState<{ id: string; label: string } | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const renameInputRef = useRef<TextInput>(null)
  const [cardBalances, setCardBalances] = useState<Record<string, CardBalance>>({})
  const [cardsLoaded, setCardsLoaded] = useState(false)
  // Which account + network the history was last fetched for: until then the
  // Activity tab shows placeholders, not "No activity yet".
  const historyKey = `${storeNetwork}:${user?.stellarPublicKey ?? ''}`
  const [historyLoadedFor, setHistoryLoadedFor] = useState<string | null>(null)

  // Each source is fetched independently and can fail on its own. Collapsing
  // all three into a silent catch is what let the screen render a stale balance
  // as if it were current — the worst possible lie for a wallet to tell.
  const [sourceFailed, setSourceFailed] = useState<SourceFlags>({
    history: false,
    chainHistory: false,
    balance: false,
  })
  // When this account's balance (on this network) was last read. Until then the
  // amount is "…", or "—" if it couldn't be read: never a 0.00 nobody checked.
  const [balanceRead, setBalanceRead] = useState<{ key: string; at: number } | null>(null)
  const balanceUpdatedAt = balanceRead?.key === historyKey ? balanceRead.at : null
  const funding = useFunding((s) => !!user?.stellarPublicKey && s.accounts.includes(user.stellarPublicKey))
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  /**
   * @param userInitiated true for pull-to-refresh. A focus-triggered refresh
   * must not animate the manual spinner, which is what made the indicator fire
   * on every navigation back to this tab.
   */
  const onRefresh = useCallback(
    async (userInitiated = true) => {
      if (userInitiated) {
        setRefreshing(true)
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      }

      const startedFor = `${useAppStore.getState().network}:${user?.stellarPublicKey ?? ''}`
      const failures: SourceFlags = { history: false, chainHistory: false, balance: false }
      // An answer that arrives after a switch of account or network is not about what's on screen.
      const stillCurrent = () => {
        const s = useAppStore.getState()
        return `${s.network}:${s.user?.stellarPublicKey ?? ''}` === startedFor
      }

      // On-chain payment history straight from Horizon (newest first). Keep
      // locally-recorded txs that Horizon hasn't indexed yet; drop them once
      // their hash shows up on-chain — same merge as TransactionHistoryScreen.
      if (user?.stellarPublicKey) {
        try {
          const onChain = await stellarService.getPaymentHistory(user.stellarPublicKey)
          if (stillCurrent()) setTransactions(mergeHistory(onChain, useAppStore.getState().transactions))
        } catch {
          failures.history = true
        }
      }

      if (user?.stellarPublicKey) {
        try {
          const onChain = await stellarService.getBalanceStrict(user.stellarPublicKey)
          if (stillCurrent()) {
            setBalance({ xlm: onChain.xlm, subentryCount: onChain.subentryCount, tokens: onChain.tokens })
            if (mounted.current) setBalanceRead({ key: startedFor, at: Date.now() })
          }
        } catch {
          failures.balance = true
        }
      }

      // Navigating away mid-flight used to leave setRefreshing(false) to run on
      // an unmounted component.
      if (!mounted.current) return
      if (stillCurrent()) {
        setSourceFailed(failures)
        setHistoryLoadedFor(startedFor)
      }
      if (userInitiated) setRefreshing(false)
    },
    [setTransactions, setBalance, user?.stellarPublicKey]
  )

  // Prefetch on-chain balances + txs every time dashboard gains focus, in the
  // background — no spinner.
  // Switching networks clears balance/history in the store; refetch right
  // away instead of waiting for the next focus.
  const lastNetwork = useRef(storeNetwork)
  useEffect(() => {
    if (lastNetwork.current === storeNetwork) return
    lastNetwork.current = storeNetwork
    onRefresh(false)
  }, [storeNetwork, onRefresh])

  useFocusEffect(
    useCallback(() => {
      onRefresh(false)
    }, [onRefresh])
  )

  // Real money on each card (its tap balance), not its spending limit.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false
      loadCardBalances(devices.filter((d) => !!d.agentPublicKey), user?.stellarPublicKey)
        .then((b) => { if (!cancelled) setCardBalances(b) })
        .catch(() => {})
        .finally(() => { if (!cancelled) setCardsLoaded(true) })
      return () => { cancelled = true }
    }, [devices, user?.stellarPublicKey, storeNetwork])
  )

  const copyAddress = async () => {
    if (!user?.stellarPublicKey) return
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    await Clipboard.setStringAsync(user.stellarPublicKey)
    toast.success('Address copied', 'Your Stellar address is on the clipboard.')
  }

  const handleRename = useCallback(() => {
    if (renameTarget && renameValue.trim()) {
      updateDevice(renameTarget.id, { label: renameValue.trim() })
      setRenameTarget(null)
      setRenameValue('')
    }
  }, [renameTarget, renameValue, updateDevice])

  const confirmDeleteWallet = useCallback((device: { id: string; label: string }) => {
    popup.confirm({
      title: `Remove ${device.label}?`,
      message: 'It disappears from this phone only. The NFC tag and its on-chain registration stay as they are.',
      icon: 'trash-outline',
      tone: 'danger',
      confirmLabel: 'Remove',
    }).then((ok) => {
      if (ok) useAppStore.getState().removeDevice(device.id)
    })
  }, [])

  const [tab, setTab] = useState<'assets' | 'activity' | 'cards'>('assets')
  const hasKey = !!user?.stellarPublicKey
  const short = (k?: string | null) => (k ? `${k.slice(0, 4)}…${k.slice(-4)}` : 'No wallet')
  // The active account's label from the wallet list (Freighter-style picker),
  // not the profile display name.
  const [activeAccount, setActiveAccount] = useState<{ label: string; publicKey: string } | null>(null)
  const [accountsOpen, setAccountsOpen] = useState(false)
  const [accountsToken, setAccountsToken] = useState(0)
  useFocusEffect(useCallback(() => { setAccountsToken((n) => n + 1) }, []))
  const accountName = activeAccount?.label || 'Account 1'
  const xlmShown = balanceUpdatedAt || balance.xlm > 0 ? formatListAmount(balance.xlm) : sourceFailed.balance ? '—' : '…'
  const spendable = spendableBalance(balance.xlm, balance.subentryCount ?? 0)
  // "…" while a card's balance loads, "—" when it couldn't be read.
  const cardPending = cardsLoaded ? '—' : '…'
  const cardAmount = (id: string) => {
    const cents = cardTotalCents(cardBalances[id])
    return cents == null ? cardPending : formatListAmount(cents / 100)
  }
  const [cardsMain, ...cardsOther] = cardTotalsByUnit(devices.map((d) => cardBalances[d.id]))
  const recent = Array.isArray(transactions) ? transactions.filter(Boolean).slice(0, 5) : []

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: Math.max(insets.bottom + 16, 24) }]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => onRefresh(true)} tintColor={Colors.gold} colors={[Colors.gold]} progressBackgroundColor={Colors.groupedBg} />
        }
      >
        {/* Account selector (takes the free width) · network · scan / notifications */}
        <View style={styles.topBar}>
          <PressableScale
            style={styles.account}
            onPress={() => setAccountsOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={`${accountName}, ${user?.stellarPublicKey ?? 'no wallet'}. Switch account`}
          >
            <View style={styles.accountRow}>
              <View style={styles.avatar}><Text style={styles.avatarText} maxFontSizeMultiplier={FontScaleCap.display}>{accountName.charAt(0).toUpperCase()}</Text></View>
              <Text style={styles.accountName} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.display}>{accountName}</Text>
              <Ionicons name="chevron-down" size={14} color={Colors.labelSecondary} />
            </View>
          </PressableScale>
          <NetworkPicker compact />
          <View style={styles.topRight}>
            <PressableScale style={styles.iconBtn} onPress={() => router.push({ pathname: '/scan-qr', params: { mode: 'pay' } })} hitSlop={4} accessibilityRole="button" accessibilityLabel="Scan a QR code to pay">
              <Ionicons name="scan-outline" size={22} color={Colors.white} />
            </PressableScale>
            <PressableScale style={styles.iconBtn} onPress={() => router.push('/settings/notifications')} hitSlop={4} accessibilityRole="button" accessibilityLabel="Notifications">
              <Ionicons name="notifications-outline" size={22} color={Colors.white} />
            </PressableScale>
          </View>
        </View>

        {/* Balance */}
        <View style={styles.balanceBlock}>
          <Text style={styles.balanceLabel}>XLM balance</Text>
          <View style={styles.balanceRow} accessible accessibilityLabel={xlmShown === '…' ? 'Loading balance' : xlmShown === '—' ? 'Balance unavailable' : `${xlmShown} XLM`}>
            <Text style={styles.balance} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={FontScaleCap.display}>
              {xlmShown}
            </Text>
            <Text style={styles.balanceAsset} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.display}>XLM</Text>
          </View>
          {sourceFailed.balance ? (
            <Text style={styles.freshWarn} numberOfLines={2}>
              Couldn’t reach Stellar{balanceUpdatedAt ? ` · showing ${formatRelativeTime(balanceUpdatedAt)}` : ''}
            </Text>
          ) : (
            <Text style={styles.fresh} numberOfLines={2}>
              {funding && balance.xlm === 0 ? 'Adding free test XLM…' : balanceUpdatedAt ? `Updated ${formatRelativeTime(balanceUpdatedAt)}` : 'Updating…'}
            </Text>
          )}
          <PressableScale style={styles.addrRow} onPress={copyAddress} disabled={!hasKey} accessibilityRole="button" accessibilityLabel="Copy wallet address">
            <Text style={styles.addrText} numberOfLines={1}>{short(user?.stellarPublicKey)}</Text>
            {hasKey && <Ionicons name="copy-outline" size={13} color={Colors.labelSecondary} />}
          </PressableScale>
        </View>

        {/* Quick actions — tinted circles, evenly distributed (fits 360dp) */}
        <View style={styles.actions}>
          <Action disc={discSize} label="Send" primary onPress={() => router.push('/send')}><Ionicons name="arrow-up" size={22} color={Colors.onGold} /></Action>
          <Action disc={discSize} label="Receive" onPress={() => router.push('/receive')}><Ionicons name="arrow-down" size={22} color={Colors.goldText} /></Action>
          <Action disc={discSize} label="Swap" onPress={() => router.push('/swap')}><Ionicons name="swap-horizontal" size={22} color={Colors.goldText} /></Action>
          <Action disc={discSize} label="Tap" onPress={() => router.push('/tap')}><TapGlyph size={22} color={Colors.goldText} /></Action>
          <Action disc={discSize} label={devices.length ? 'Fund card' : 'Link card'} onPress={() => router.push(devices.length === 1 ? `/agent-fund/${devices[0].id}` : devices[0] ? '/(tabs)/pos' : '/link-device')}><Ionicons name="add" size={24} color={Colors.goldText} /></Action>
        </View>

        {storeNetwork === 'testnet' && hasKey && !!balanceUpdatedAt && balance.xlm === 0 && !funding && <TestnetFaucetBanner />}

        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: 'assets', label: 'Assets' },
            { value: 'activity', label: 'Activity' },
            { value: 'cards', label: 'Cards' },
          ]}
        />

        {tab === 'assets' && (
          <ListSection style={styles.sectionTop}>
            <ListRow
              iconNode={<TokenIcon asset="native" size={30} />}
              title="Stellar Lumens"
              subtitle="XLM"
              value={xlmShown}
              valueColor={Colors.white}
              valueSub={xlmShown === '…' || xlmShown === '—' ? undefined : `Available ${formatListAmount(spendable)}`}
            />
            <ListRow
              iconNode={<View style={styles.coin}><TapGlyph size={17} color={Colors.gold} /></View>}
              title="On your cards"
              subtitle={devices.length ? `${devices.length} ${devices.length === 1 ? 'card' : 'cards'}` : 'Link a card to tap and pay'}
              value={!devices.length ? undefined : cardsMain ? formatListAmount(cardsMain.cents / 100) : cardPending}
              valueColor={Colors.white}
              valueSub={devices.length && cardsMain ? `${cardsMain.unit}${cardsOther.length ? ` + ${formatCardTotals(cardsOther)}` : ''}` : undefined}
              chevron={!devices.length}
              onPress={() => (devices.length ? setTab('cards') : router.push('/link-device'))}
            />
            {(balance.tokens ?? []).map((t) => (
              <ListRow
                key={`${t.code}:${t.issuer}`}
                iconNode={<TokenIcon asset={{ code: t.code, issuer: t.issuer }} size={30} />}
                title={knownAsset(storeNetwork, t)?.name ?? t.code}
                subtitle={t.authorized === false ? 'Waiting for the issuer to approve' : `${t.code} · ${knownAsset(storeNetwork, t)?.domain ?? `${t.issuer.slice(0, 4)}…${t.issuer.slice(-4)}`}`}
                value={formatListAmount(t.balance)}
                valueColor={Colors.white}
                valueSub={t.code}
                onPress={() => router.push({ pathname: '/token/[id]', params: { id: `${t.code}:${t.issuer}` } })}
              />
            ))}
            <ListRow icon="add" iconColor={Colors.gold} title="Add token" titleColor={Colors.goldText} onPress={() => router.push('/token/add')} />
          </ListSection>
        )}

        {tab === 'activity' && (
          recent.length === 0 && hasKey && (refreshing || historyLoadedFor !== historyKey) ? (
            <View style={styles.sectionTop} accessible accessibilityLabel="Loading activity">{[1, 2, 3].map((i) => <SkeletonLoader key={i} variant="transaction" />)}</View>
          ) : recent.length === 0 ? (
            <EmptyState
              icon="receipt-outline"
              title={sourceFailed.history ? 'Couldn’t load activity' : 'No activity yet'}
              description={sourceFailed.history ? 'Stellar didn’t respond. Pull down to retry.' : 'Payments you send, receive or tap show up here.'}
            />
          ) : (
            <ListSection style={styles.sectionTop}>
              {recent.map((tx, i) => <ActivityRow key={tx.id || `tx-${i}`} tx={tx} onPress={() => router.push(`/transaction/${tx.id || 'unknown'}`)} />)}
              <ListRow title="See all activity" titleColor={Colors.goldText} chevron onPress={() => router.push('/transactions')} />
            </ListSection>
          )
        )}

        {tab === 'cards' && (
          <ListSection style={styles.sectionTop} footer={devices.length ? 'Press and hold a card to rename or remove it.' : undefined}>
            {devices.map((d) => {
              const st = DEVICE_STATUS[d.status] ?? DEVICE_STATUS_FALLBACK
              return (
                <ListRow
                  key={d.id}
                  iconNode={<TapGlyph size={18} color={Colors.gold} />}
                  iconColor={Colors.gold}
                  title={d.label}
                  subtitle={st.label}
                  subtitleColor={st.color}
                  value={cardAmount(d.id)}
                  valueColor={Colors.white}
                  valueSub={cardBalances[d.id]?.unit ?? undefined}
                  onPress={() => router.push(`/agent/${d.id}`)}
                  onLongPress={() => { setRenameTarget({ id: d.id, label: d.label }); setRenameValue(d.label) }}
                />
              )
            })}
            <ListRow icon="add" iconColor={Colors.gold} title="Link a card" titleColor={Colors.goldText} onPress={() => router.push('/link-device')} />
          </ListSection>
        )}
      </ScrollView>

      <WalletSwitcher
        hideTrigger
        visible={accountsOpen}
        onVisibleChange={setAccountsOpen}
        refreshToken={accountsToken}
        onActiveChange={setActiveAccount}
        onImportRequest={() => router.push('/import-wallet')}
        // A new account starts unfunded; Friendbot opens it on Testnet only.
        onAccountCreated={(pub) => { void fundNewAccount(pub) }}
      />

      <Dialog
        visible={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        title="Rename card"
        confirmLabel="Save"
        onConfirm={handleRename}
        confirmDisabled={!renameValue.trim()}
      >
        <View style={styles.renameField}>
          <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold}
            ref={renameInputRef}
            style={styles.renameInput}
            value={renameValue}
            onChangeText={setRenameValue}
            placeholder="Card name"
            placeholderTextColor={Colors.labelTertiary}
            autoFocus
            maxLength={32}
            returnKeyType="done"
            onSubmitEditing={handleRename}
            accessibilityLabel="Card name"
          />
          <Text style={styles.renameCount}>{renameValue.length}/32</Text>
        </View>
        {renameTarget && (
          <PressableScale style={styles.removeLink} onPress={() => { const t = renameTarget; setRenameTarget(null); confirmDeleteWallet(t) }} accessibilityRole="button">
            <Text style={styles.removeText}>Remove from this phone</Text>
          </PressableScale>
        )}
      </Dialog>
    </SafeAreaView>
  )
}

function Action({ label, children, onPress, primary, disc = 52 }: { label: string; children: ReactNode; onPress: () => void; primary?: boolean; disc?: number }) {
  return (
    <PressableScale style={styles.action} onPress={onPress} pressedScale={0.94} pressedOpacity={0.8} accessibilityRole="button" accessibilityLabel={label}>
      <View style={[styles.actionDisc, { width: disc, height: disc, borderRadius: disc / 2 }, primary && styles.actionDiscPrimary]}>{children}</View>
      <Text style={styles.actionLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={FontScaleCap.row}>{label}</Text>
    </PressableScale>
  )
}

const ActivityRow = memo(function ActivityRow({ tx, onPress, last }: { tx: Transaction; onPress: () => void; last?: boolean }) {
  if (!tx || typeof tx !== 'object') return null
  const swap = isSwapTx(tx)
  const incoming = !swap && isIncomingTx(tx)
  const failed = tx.status === 'failed'
  const direction = swap ? 'Swapped' : incoming ? 'Received' : 'Sent'
  const when = shortWhen(tx.createdAt)
  const status = tx.status === 'confirmed' ? '' : ` · ${tx.status.charAt(0).toUpperCase()}${tx.status.slice(1)}`
  return (
    <ListRow
      iconNode={<Ionicons name={failed ? 'close' : swap ? 'swap-horizontal' : incoming ? 'arrow-down' : 'arrow-up'} size={18} color={failed ? Colors.danger : incoming ? Colors.success : Colors.white} />}
      iconColor={failed ? Colors.danger : incoming ? Colors.success : undefined}
      tileColor={failed || incoming ? undefined : Colors.elevatedBg}
      title={txTitle(tx)}
      subtitle={`${txCounterparty(tx) || direction} · ${when}${status}`}
      accessibilityLabel={swap ? `${direction} ${formatSwapPair(tx)}, ${when}${status}` : `${txTitle(tx)}, ${direction} ${formatSignedAmount(tx)}, ${when}${status}`}
      value={formatSignedAmount(tx)}
      valueSub={swap ? formatSwapSpent(tx) : undefined}
      valueColor={failed ? Colors.labelSecondary : incoming ? Colors.success : Colors.white}
      onPress={onPress}
      last={last}
    />
  )
})

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: Layout.gutter },

  // Account (takes the leftover width, left-aligned) · network · icons.
  topBar: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingTop: Spacing.sm },
  // The glyph sits 11dp inside its 44dp target: pull it out to the margin.
  topRight: { flexDirection: 'row', alignItems: 'center', marginLeft: -Spacing.sm, marginRight: -11 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  account: { flex: 1, minWidth: 0, alignItems: 'flex-start', minHeight: 44, justifyContent: 'center' },
  accountRow: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  avatar: { width: 28, height: 28, borderRadius: 14, backgroundColor: Colors.goldTint, alignItems: 'center', justifyContent: 'center' },
  avatarText: { ...Type.footnote, fontWeight: '600', color: Colors.goldText },
  accountName: { ...Type.headline, flexShrink: 1 },

  balanceBlock: { alignItems: 'center', paddingTop: Spacing.xl, paddingBottom: Spacing.lg },
  balanceLabel: { ...Type.subhead },
  balanceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, maxWidth: '100%' },
  balance: { ...Type.display, flexShrink: 1 },
  balanceAsset: { ...Type.title3, fontFamily: Fonts.displayRg, color: Colors.labelSecondary },
  fresh: { ...Type.footnote, marginTop: 4, textAlign: 'center' },
  freshWarn: { ...Type.footnote, color: Colors.warning, marginTop: 4, textAlign: 'center' },
  addrRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 32, marginTop: Spacing.sm, paddingHorizontal: 12, borderRadius: 999, backgroundColor: Colors.groupedBg },
  addrText: { ...Type.footnote, fontFamily: Fonts.mono },

  // Five equal columns across the content width (no fixed-width cells: they
  // overflowed a 360dp screen and clipped Send / Fund card).
  actions: { flexDirection: 'row', justifyContent: 'space-between', paddingBottom: Spacing.lg },
  action: { flex: 1, maxWidth: 76, minHeight: 44, alignItems: 'center', gap: Spacing.sm },
  actionDisc: { backgroundColor: Colors.goldTint, alignItems: 'center', justifyContent: 'center' },
  actionDiscPrimary: { backgroundColor: Colors.gold },
  actionLabel: { ...Type.caption1, alignSelf: 'stretch', textAlign: 'center', color: Colors.white, fontWeight: '500' },

  sectionTop: { marginTop: Spacing.md },
  coin: { width: 30, height: 30, borderRadius: 15, backgroundColor: Colors.elevatedBg, alignItems: 'center', justifyContent: 'center' },

  renameField: {
    alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.md,
    paddingHorizontal: 12, minHeight: 44, borderRadius: Layout.groupRadius, backgroundColor: Colors.fillTertiary,
  },
  renameInput: { flex: 1, fontSize: Type.body.fontSize, color: Colors.white, paddingVertical: Spacing.sm },
  renameCount: { ...Type.caption1 },
  removeLink: { alignSelf: 'center', paddingTop: Spacing.md, minHeight: 44, justifyContent: 'center' },
  removeText: { ...Type.body, color: Colors.danger },
})
