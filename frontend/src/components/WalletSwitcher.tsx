import { useState, useEffect, useCallback } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, Fonts, Type, Layout, FontScaleCap } from '@/constants/theme'
import { walletService, WalletListItem } from '@/services/wallet'
import { createAccount, switchAccount, removeAccount, ensureActiveListed } from '@/services/accounts'
import { refreshBalances } from '@/lib/tokens'
import { Sheet, Dialog } from '@/components/popup/Popup'
import { TextAction, ListSection, ListRow } from '@/components/ui/List'
import { EmptyState } from '@/components/EmptyState'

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

/** A dialog over the sheet: a notice, or (with `remove`) the removal question. */
interface Prompt { title: string; message: string; remove?: string }

const displayAddress = (addr: string) => `${addr.slice(0, 6)}…${addr.slice(-4)}`

export function WalletSwitcher({ onImportRequest, onAccountCreated, visible: visibleProp, onVisibleChange, hideTrigger, onActiveChange, refreshToken }: WalletSwitcherProps) {
  const [wallets, setWallets] = useState<WalletListItem[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [visibleState, setVisibleState] = useState(false)
  const visible = visibleProp ?? visibleState
  const setVisible = (v: boolean) => { setVisibleState(v); onVisibleChange?.(v) }

  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  // Rendered inside the sheet, not through popup.*: iOS can't present the
  // app-wide popup host while this sheet's modal is up. The content outlives
  // `promptOpen` so it doesn't blank out during the fade.
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [promptOpen, setPromptOpen] = useState(false)
  const ask = (p: Prompt) => { setPrompt(p); setPromptOpen(true) }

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
    else setEditing(false)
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
      ask({ title: 'Couldn’t switch', message: e?.message ?? 'Try again.' })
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
      ask({ title: 'Couldn’t create the account', message: e?.message ?? 'Try again.' })
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = (publicKey: string) => {
    if (publicKey === wallets[activeIndex]?.stellarPublic) {
      ask({ title: 'This account is in use', message: 'Switch to another account first, then remove this one.' })
      return
    }
    const index = wallets.findIndex((w) => w.stellarPublic === publicKey)
    const target = wallets[index]
    const phraseStaysHere = wallets.some((w) => w.stellarPublic !== publicKey && phraseGroup(w) === phraseGroup(target))
    ask({
      title: `Remove ${target?.label || `Account ${index + 1}`}?`,
      message: phraseStaysHere
        ? 'Its keys and cards are deleted from this phone. Its funds stay on Stellar. To get it back, switch to another account of the same recovery phrase and tap Create account.'
        : 'Its keys and cards are deleted from this phone. Its funds stay on Stellar. No other account here uses its recovery phrase, so make sure the phrase is written down: importing it is the only way back.',
      remove: publicKey,
    })
  }

  const confirmPrompt = async () => {
    setPromptOpen(false)
    if (!prompt?.remove) return
    try {
      await removeAccount(prompt.remove)
    } catch (e: any) {
      ask({ title: 'Couldn’t remove the account', message: e?.message ?? 'Try again.' })
    }
    refresh()
  }

  // Accounts made with "Create account" share their phrase with account 1 of it.
  const phraseGroup = (w?: WalletListItem) => (w ? w.rootPublic ?? w.stellarPublic : '')
  const phrases = [...new Set(wallets.map(phraseGroup))]
  // Naming the phrase only helps when there is more than one.
  const subtitleFor = (w: WalletListItem) =>
    phrases.length > 1 ? `${displayAddress(w.stellarPublic)} · Phrase ${phrases.indexOf(phraseGroup(w)) + 1}` : displayAddress(w.stellarPublic)
  const canEdit = wallets.length > 1

  return (
    <>
      {!hideTrigger && <PressableScale
        style={styles.trigger}
        onPress={() => setVisible(true)}
        accessibilityRole="button"
        accessibilityLabel={`${wallets[activeIndex]?.label || `Account ${activeIndex + 1}`}. Switch account`}
      >
        <View style={styles.triggerTile}><Ionicons name="wallet" size={18} color={Colors.goldText} /></View>
        <View style={styles.triggerInfo}>
          <Text style={styles.triggerText} numberOfLines={1}>
            {wallets[activeIndex]?.label || `Account ${activeIndex + 1}`}
          </Text>
          <Text style={styles.triggerSubText} numberOfLines={1}>
            {wallets[activeIndex]?.stellarPublic
              ? displayAddress(wallets[activeIndex].stellarPublic)
              : '—'}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={Colors.labelTertiary} />
      </PressableScale>}

      <Sheet
        visible={visible}
        onClose={() => setVisible(false)}
        title="Accounts"
        footer={
          <ListSection raised first>
            <ListRow icon="add" iconColor={Colors.gold} title={busy ? 'Working…' : 'Create account'} titleColor={Colors.goldText} onPress={handleCreate} disabled={busy} />
            <ListRow icon="download-outline" iconColor={Colors.gold} title="Import a wallet" titleColor={Colors.goldText} onPress={() => { setVisible(false); onImportRequest() }} disabled={busy} />
          </ListSection>
        }
      >
        {wallets.length === 0 ? (
          <EmptyState icon="wallet-outline" title="No accounts yet" description="Create an account or import a wallet to get started." />
        ) : (
          <>
            <View style={styles.listHead}>
              <Text style={styles.listHint}>{editing ? 'Choose an account to remove' : canEdit ? 'Tap an account to switch' : 'On this phone'}</Text>
              {canEdit && <TextAction label={editing ? 'Done' : 'Edit'} onPress={() => setEditing((e) => !e)} />}
            </View>
            <ListSection raised first>
              {wallets.map((w, i) => {
                const active = i === activeIndex
                const label = w.label || `Account ${i + 1}`
                return (
                  <ListRow
                    key={w.stellarPublic}
                    iconNode={<View style={[styles.avatar, active && styles.avatarActive]}><Text style={[styles.avatarText, active && styles.avatarTextActive]} maxFontSizeMultiplier={FontScaleCap.display}>{label.charAt(0).toUpperCase()}</Text></View>}
                    title={label}
                    subtitle={subtitleFor(w)}
                    right={active
                      ? <Ionicons name="checkmark" size={20} color={Colors.gold} />
                      : editing ? <Ionicons name="remove-circle" size={22} color={Colors.danger} /> : undefined}
                    onPress={() => (editing ? handleRemove(w.stellarPublic) : handleSwitch(i))}
                    onLongPress={() => handleRemove(w.stellarPublic)}
                    accessibilityLabel={`${label}, ${displayAddress(w.stellarPublic)}${active ? ', in use' : editing ? '. Remove' : '. Switch to it'}`}
                  />
                )
              })}
            </ListSection>
          </>
        )}
        <Dialog
          visible={promptOpen}
          onClose={() => setPromptOpen(false)}
          title={prompt?.title ?? ''}
          message={prompt?.message}
          tone={prompt?.remove ? 'danger' : 'brand'}
          details={prompt?.remove ? [{ label: 'Account', value: displayAddress(prompt.remove), mono: true }] : undefined}
          confirmLabel={prompt?.remove ? 'Remove' : 'OK'}
          cancelLabel={prompt?.remove ? 'Keep' : null}
          onConfirm={confirmPrompt}
        />
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({
  trigger: { flexDirection: 'row', alignItems: 'center', minHeight: 60, paddingVertical: Spacing.sm, gap: 12 },
  triggerTile: { width: Layout.iconTile, height: Layout.iconTile, borderRadius: Layout.tileRadius, backgroundColor: Colors.goldTint, alignItems: 'center', justifyContent: 'center' },
  triggerInfo: { flex: 1, gap: 2 },
  triggerText: { ...Type.body },
  triggerSubText: { ...Type.footnote, fontFamily: Fonts.mono },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, paddingHorizontal: Layout.gutter },
  listHint: { ...Type.footnote, flexShrink: 1 },
  avatar: { width: 30, height: 30, borderRadius: 15, backgroundColor: Colors.fillTertiary, alignItems: 'center', justifyContent: 'center' },
  avatarActive: { backgroundColor: Colors.goldTint },
  avatarText: { ...Type.footnote, fontWeight: '600', color: Colors.white },
  avatarTextActive: { color: Colors.goldText },
})
