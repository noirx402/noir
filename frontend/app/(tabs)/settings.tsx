import { useCallback, useState } from 'react'
import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useFocusEffect, useRouter } from 'expo-router'
import * as Clipboard from 'expo-clipboard'
import { popup } from '@/components/popup/Popup'
import { PressableScale } from '@/components/brand/PressableScale'
import { NetworkPicker } from '@/components/NetworkPicker'
import { PageTitle, ListSection, ListRow } from '@/components/ui/List'
import { nfcUnavailableCopy } from '@/lib/nfcAvailability'
import { useAppStore } from '@/store/useAppStore'
import { useToast } from '@/components/ToastProvider'
import { Colors, Spacing, Fonts, Type, Layout } from '@/constants/theme'
import { walletService } from '@/services/wallet'
import { ensureActiveListed, wipeAllAccounts } from '@/services/accounts'
import { x402 } from '@/domain/x402'

function lockLabel(sec: number): string {
  if (sec <= 0) return 'Immediately'
  return sec < 60 ? `${sec}s` : `${Math.round(sec / 60)} min`
}

export default function SettingsScreen() {
  const router = useRouter()
  const toast = useToast()
  const { user, nfcSupported, nfcUnavailableReason, security, reset } = useAppStore()
  const [busy, setBusy] = useState(false)
  // The active account, read as WalletSwitcher does, so this row matches Home.
  const [account, setAccount] = useState<{ label: string; publicKey: string } | null>(null)
  const key = user?.stellarPublicKey
  const name = account && account.publicKey === key ? account.label : 'My wallet'
  useFocusEffect(useCallback(() => {
    let cancelled = false
    ;(async () => {
      await ensureActiveListed().catch(() => {})
      const [list, index] = await Promise.all([walletService.getWalletList(), walletService.getActiveWalletIndex()])
      const w = list[index]
      if (!cancelled) setAccount(w ? { label: w.label || `Account ${index + 1}`, publicKey: w.stellarPublic } : null)
    })().catch(() => {})
    return () => { cancelled = true }
  }, [key]))

  const copyAddress = async () => {
    if (!key) return
    await Clipboard.setStringAsync(key)
    toast.success('Address copied', 'Your Stellar address is on the clipboard.')
  }

  const handleReset = () => {
    popup.confirm({
      title: 'Reset this phone?',
      message: 'This removes every account from this phone. Make sure each recovery phrase is written down. They’re the only way back in.',
      icon: 'log-out-outline',
      tone: 'danger',
      confirmLabel: 'Reset this phone',
    }).then(async (ok) => {
      if (!ok) return
      setBusy(true)
      await wipeAllAccounts()
      await x402.clearAllAgents()
      reset()
      router.replace('/onboarding')
    })
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.titleWrap}><PageTitle title="Settings" /></View>

        {/* Account card (Apple ID row) */}
        <ListSection first>
          <PressableScale style={styles.account} onPress={() => router.push('/profile')} pressedOpacity={0.55} accessibilityRole="button" accessibilityLabel={`${name}. Open profile`}>
            <View style={styles.avatar}><Text style={styles.avatarText}>{name.charAt(0).toUpperCase()}</Text></View>
            <View style={styles.accountBody}>
              <Text style={styles.accountName} numberOfLines={1}>{name}</Text>
              <PressableScale style={styles.addr} onPress={copyAddress} disabled={!key} hitSlop={8} accessibilityRole="button" accessibilityLabel="Copy Stellar address">
                <Text style={styles.addrText}>{key ? `${key.slice(0, 8)}…${key.slice(-4)}` : 'No wallet'}</Text>
                {!!key && <Ionicons name="copy-outline" size={14} color={Colors.labelSecondary} />}
              </PressableScale>
            </View>
            <Ionicons name="chevron-forward" size={16} color={Colors.labelTertiary} />
          </PressableScale>
        </ListSection>

        <ListSection header="Security">
          <ListRow icon="finger-print" iconColor={Colors.gold} title="Unlock & auto-lock" value={lockLabel(security.backgroundLockTimeoutSec)} chevron onPress={() => router.push('/settings/security')} />
          <ListRow icon="key" iconColor={Colors.gold} title="Recovery phrase & keys" chevron onPress={() => router.push('/settings/export-keys')} />
        </ListSection>

        <ListSection header="Network">
          <ListRow icon="globe-outline" iconColor={Colors.gold} title="Stellar network" right={<View style={styles.pickerSlot}><NetworkPicker align="right" /></View>} />
          <ListRow icon="radio-outline" iconColor={Colors.gold} title="NFC" value={nfcSupported ? 'Available' : nfcUnavailableCopy(nfcUnavailableReason ?? 'no-hardware').status} valueColor={nfcSupported ? Colors.labelSecondary : Colors.danger} />
        </ListSection>

        <ListSection header="Cards & alerts" footer="Each card gets its own agent key with a spending limit you set.">
          <ListRow icon="card" iconColor={Colors.gold} title="Link a card" chevron onPress={() => router.push('/link-device')} />
          <ListRow icon="notifications" iconColor={Colors.gold} title="Notifications" chevron onPress={() => router.push('/settings/notifications')} />
        </ListSection>

        <ListSection header="About">
          <ListRow icon="information-circle" iconColor={Colors.gold} title="Noir" value="v1.0.0" />
        </ListSection>

        <ListSection>
          <ListRow title="Sign out & reset this phone" titleColor={Colors.danger} onPress={handleReset} disabled={busy} />
        </ListSection>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  content: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.xxl },
  titleWrap: { marginHorizontal: -Layout.gutter, marginBottom: Spacing.sm },
  account: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 76, paddingVertical: 12, paddingHorizontal: Layout.gutter },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: Colors.goldTint, alignItems: 'center', justifyContent: 'center' },
  avatarText: { ...Type.title2, color: Colors.goldText },
  accountBody: { flex: 1, minWidth: 0 },
  // Centres the chip in the row (the picker hugs flex-start on its own).
  pickerSlot: { justifyContent: 'center' },
  accountName: { ...Type.title3 },
  addr: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 28 },
  addrText: { ...Type.footnote, fontFamily: Fonts.mono },
})
