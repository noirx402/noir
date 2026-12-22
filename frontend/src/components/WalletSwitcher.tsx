import { useState, useEffect, useCallback } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, Fonts, Type, Layout } from '@/constants/theme'
import { walletService, WalletListItem } from '@/services/wallet'
import { createAccount, switchAccount, removeAccount, ensureActiveListed } from '@/services/accounts'
import { refreshBalances } from '@/lib/tokens'
import { Button } from '@/components/Button'
import { Sheet, popup } from '@/components/popup/Popup'
import { TextAction, ListSection, ListRow } from '@/components/ui/List'

interface WalletSwitcherProps {
  onImportRequest: () => void
  /** Called with the new account's address (e.g. to fund it on Testnet). */
  onAccountCreated?: (publicKey: string) => void
  /** Controlled sheet (e.g. opened from the Home account name). */
  visible?: boolean
  onVisibleChange?: (visible: boolean) => void
  /** Render only the sheet, no trigger row. */
  hideTrigger?: boolean
  /** Reports the active account (label falls back to "Account N"). */
  onActiveChange?: (account: { label: string; publicKey: string } | null) => void
  /** Change it to re-read the account list (e.g. on screen focus). */
  refreshToken?: number
}

export function WalletSwitcher({ onImportRequest, onAccountCreated, visible: visibleProp, onVisibleChange, hideTrigger, onActiveChange, refreshToken }: WalletSwitcherProps) {
  const [wallets, setWallets] = useState<WalletListItem[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [visibleState, setVisibleState] = useState(false)
  const visible = visibleProp ?? visibleState
  const setVisible = (v: boolean) => { setVisibleState(v); onVisibleChange?.(v) }

  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    await ensureActiveListed().catch(() => {})
    const list = await walletService.getWalletList()
    const idx = await walletService.getActiveWalletIndex()
    setWallets(list)
    setActiveIndex(idx)
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh, refreshToken])

  useEffect(() => {
    const w = wallets[activeIndex]
    onActiveChange?.(w ? { label: w.label || `Account ${activeIndex + 1}`, publicKey: w.stellarPublic } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallets, activeIndex])

  useEffect(() => {
    if (visible) refresh()
  }, [visible, refresh])

  const handleSwitch = async (index: number) => {
    const target = wallets[index]
    if (!target || busy) return
    if (index === activeIndex) { setVisible(false); return }
    setBusy(true)
    try {
      await switchAccount(target.stellarPublic)
      setActiveIndex(index)
      setVisible(false)
      refreshBalances(target.stellarPublic).catch(() => {})
    } catch (e: any) {
      popup.notice({ title: "Couldn't switch", message: e?.message ?? 'Try again.', icon: 'alert-circle-outline', buttonLabel: 'OK' })
    } finally {
      setBusy(false)
    }
  }

  const handleCreate = async () => {
    if (busy) return
    setBusy(true)
    try {
      const keys = await createAccount()
      await refresh()
      setVisible(false)
      refreshBalances(keys.stellarPublic).catch(() => {})
      onAccountCreated?.(keys.stellarPublic)
    } catch (e: any) {
      popup.notice({ title: "Couldn't create the account", message: e?.message ?? 'Try again.', icon: 'alert-circle-outline', buttonLabel: 'OK' })
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async (publicKey: string) => {
    if (publicKey === wallets[activeIndex]?.stellarPublic) {
      popup.notice({
        title: 'This wallet is active',
        message: 'Switch to another wallet first, then remove this one.',
        icon: 'swap-horizontal-outline',
        buttonLabel: 'OK',
      })
      return
    }
    const ok = await popup.confirm({
      title: 'Remove wallet?',
      message: 'Its keys and cards are deleted from this phone. Its funds stay on Stellar: restore it any time with its recovery phrase.',
      icon: 'trash-outline',
      tone: 'danger',
      details: [{ label: 'Wallet', value: displayAddress(publicKey), mono: true }],
      confirmLabel: 'Remove',
      cancelLabel: 'Keep',
    })
    if (!ok) return
    await removeAccount(publicKey).catch(() => {})
    refresh()
  }

  // Accounts made with "Create account" share their phrase with account 1 of it.
  const phraseGroup = (w?: WalletListItem) => (w ? w.rootPublic ?? w.stellarPublic : '')
  const phraseNumber = (w: WalletListItem) => {
    const groups: string[] = []
    for (const o of wallets) if (!groups.includes(phraseGroup(o))) groups.push(phraseGroup(o))
    return groups.indexOf(phraseGroup(w)) + 1
  }

  const displayAddress = (addr: string) => `${addr.slice(0, 8)}...${addr.slice(-4)}`

  return (
    <>
      {!hideTrigger && <PressableScale
        style={styles.trigger}
        onPress={() => setVisible(true)}
        accessibilityRole="button"
        accessibilityLabel="Switch wallet"
      >
        <View style={styles.triggerTile}><Ionicons name="wallet" size={18} color={Colors.goldText} /></View>
        <View style={styles.triggerInfo}>
          <Text style={styles.triggerText}>
            {wallets[activeIndex]?.label || `Wallet ${activeIndex + 1}`}
          </Text>
          <Text style={styles.triggerSubText} numberOfLines={1}>
            {wallets[activeIndex]?.stellarPublic
              ? `${wallets[activeIndex].stellarPublic.slice(0, 8)}…${wallets[activeIndex].stellarPublic.slice(-6)}`
              : '—'}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={Colors.labelTertiary} />
      </PressableScale>}

      <Sheet
        visible={visible}
        onClose={() => setVisible(false)}
        title="Accounts"
        subtitle="Tap to switch. Long-press to remove."
        footer={
          <View>
            <TextAction label={busy ? 'Working…' : 'Create account'} icon="add-circle-outline" onPress={handleCreate} />
            <TextAction label="Import a wallet" icon="download-outline" onPress={() => { setVisible(false); onImportRequest() }} />
          </View>
        }
      >
        {wallets.length === 0 ? (
          <View style={styles.empty}>
            <Ionicons name="wallet-outline" size={40} color={Colors.labelSecondary} />
            <Text style={styles.emptyText}>No wallets yet</Text>
            <Text style={styles.emptySub}>Create or import a wallet to get started</Text>
          </View>
        ) : (
          <ListSection raised first>
            {wallets.map((w, i) => {
              const active = i === activeIndex
              const label = w.label || `Account ${i + 1}`
              const phrase = phraseGroup(w) !== phraseGroup(wallets[0]) || wallets.some((o) => o !== w && phraseGroup(o) === phraseGroup(w))
              return (
                <ListRow
                  key={w.stellarPublic}
                  iconNode={<View style={[styles.avatar, active && styles.avatarActive]}><Text style={[styles.avatarText, active && styles.avatarTextActive]}>{label.charAt(0).toUpperCase()}</Text></View>}
                  title={label}
                  subtitle={`${displayAddress(w.stellarPublic)}${phrase ? `  ·  Phrase ${phraseNumber(w)}` : ''}`}
                  right={active ? <Ionicons name="checkmark" size={20} color={Colors.gold} accessibilityLabel="Active" /> : undefined}
                  onPress={() => handleSwitch(i)}
                  onLongPress={() => handleRemove(w.stellarPublic)}
                  accessibilityLabel={`${label}${active ? ', active' : ''}. Long-press to remove`}
                />
              )
            })}
          </ListSection>
        )}
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({
  trigger: { flexDirection: 'row', alignItems: 'center', minHeight: 60, paddingVertical: Spacing.sm, gap: 12 },
  triggerTile: { width: Layout.iconTile, height: Layout.iconTile, borderRadius: Layout.tileRadius, backgroundColor: Colors.goldTint, alignItems: 'center', justifyContent: 'center' },
  triggerInfo: { flex: 1, gap: 2 },
  triggerText: { ...Type.body },
  triggerSubText: { fontFamily: Fonts.mono, fontSize: 12, color: Colors.labelSecondary },
  empty: { alignItems: 'center', paddingVertical: Spacing.xxl, gap: Spacing.sm },
  emptyText: { ...Type.headline },
  emptySub: { ...Type.subhead, textAlign: 'center' },
  avatar: { width: 30, height: 30, borderRadius: 15, backgroundColor: Colors.fillTertiary, alignItems: 'center', justifyContent: 'center' },
  avatarActive: { backgroundColor: Colors.goldTint },
  avatarText: { ...Type.footnote, fontWeight: '600', color: Colors.white },
  avatarTextActive: { color: Colors.goldText },
})
