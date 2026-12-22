import { useCallback, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, TextInput, KeyboardAvoidingView, Platform } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useFocusEffect, useRouter } from 'expo-router'
import { Colors, Spacing, Fonts, Layout, Type } from '@/constants/theme'
import { Button } from '@/components/Button'
import { Toast } from '@/components/Toast'
import { renameAccount } from '@/services/accounts'
import { WalletSwitcher } from '@/components/WalletSwitcher'
import { stellarService } from '@/services/stellar-service'
import { useAppStore } from '@/store/useAppStore'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ListRow, TextAction, ListSection } from '@/components/ui/List'

export function ProfileScreen() {
  const router = useRouter()
  const { user, setUser } = useAppStore()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [toast, setToast] = useState<{ visible: boolean; type: 'success' | 'info' | 'error'; title: string; message?: string }>({
    visible: false,
    type: 'info',
    title: '',
  })
  const showToast = (title: string, message?: string, type: 'success' | 'info' | 'error' = 'info') => {
    setToast({ visible: true, type, title, message })
  }

  // Re-read the account list on return (e.g. after importing a wallet).
  const [focusCount, setFocusCount] = useState(0)
  useFocusEffect(useCallback(() => { setFocusCount((n) => n + 1) }, []))

  const handleSave = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      showToast('Name required', 'Enter a name to save it.', 'error')
      return
    }
    if (user) {
      setUser({ ...user, displayName: trimmed })
      // Home and Settings show the active account's label, so rename that too.
      try {
        if (user.stellarPublicKey) await renameAccount(user.stellarPublicKey, trimmed)
      } catch {
        showToast('Couldn’t save the name', 'Try again.', 'error')
        return
      }
      setFocusCount((n) => n + 1)
    }
    setEditing(false)
    setToast({ visible: true, type: 'success', title: 'Name saved' })
  }

  // The active account, as WalletSwitcher reads it (same name as on Home).
  const [account, setAccount] = useState<{ label: string; publicKey: string } | null>(null)
  const display = account?.label ?? 'My wallet'
  const key = user?.stellarPublicKey

  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Profile" onBackPress={() => router.back()} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.hero}>
            <View style={styles.avatar}><Text style={styles.avatarText}>{display.charAt(0).toUpperCase()}</Text></View>
            <Text style={styles.name} numberOfLines={1} accessibilityRole="header">{display}</Text>
            <PressableScale
              style={styles.addr}
              onPress={async () => { if (key) { await Clipboard.setStringAsync(key); showToast('Address copied', 'Your Stellar address is on the clipboard.', 'success') } }}
              disabled={!key}
              accessibilityRole="button"
              accessibilityLabel="Copy Stellar address"
            >
              <Text style={styles.addrText}>{key ? `${key.slice(0, 8)}…${key.slice(-4)}` : 'No wallet'}</Text>
              {!!key && <Ionicons name="copy-outline" size={14} color={Colors.labelSecondary} />}
            </PressableScale>
          </View>

          {editing ? (
            <ListSection header="Name" footer="Names this account on this phone, and shows when you ask someone for a payment.">
              <View style={styles.edit}>
                <TextInput selectionColor={Colors.gold} cursorColor={Colors.gold} style={styles.input} value={name} onChangeText={setName} placeholder="Name" placeholderTextColor={Colors.labelTertiary} maxLength={32} autoFocus returnKeyType="done" onSubmitEditing={handleSave} accessibilityLabel="Name" />
                <Button label="Save" onPress={handleSave} fullWidth />
                <TextAction label="Cancel" onPress={() => { setEditing(false) }} />
              </View>
            </ListSection>
          ) : (
            <ListSection header="Name" footer="Names this account on this phone, and shows when you ask someone for a payment.">
              <ListRow title="Name" value={display} chevron onPress={() => { setName(display); setEditing(true) }} />
            </ListSection>
          )}

          <ListSection header="Account in use">
            <View style={styles.switcher}>
              <WalletSwitcher
                onActiveChange={setAccount}
                refreshToken={focusCount}
                onImportRequest={() => router.push('/import-wallet')}
                // A new account starts unfunded; Friendbot opens it on Testnet only.
                onAccountCreated={(pub) => { if (stellarService.networkName === 'testnet') stellarService.fundAccount(pub).catch(() => {}) }}
              />
            </View>
          </ListSection>
        </ScrollView>
      </KeyboardAvoidingView>

      <Toast visible={toast.visible} type={toast.type} title={toast.title} message={toast.message} onDismiss={() => setToast((prev) => ({ ...prev, visible: false }))} />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  content: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.xxl },
  hero: { alignItems: 'center', gap: Spacing.xs, paddingTop: Spacing.sm },
  avatar: { width: 72, height: 72, borderRadius: 36, backgroundColor: Colors.goldTint, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.sm },
  avatarText: { ...Type.title1, color: Colors.goldText },
  name: { ...Type.title3, textAlign: 'center' },
  addr: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28 },
  addrText: { ...Type.footnote, fontFamily: Fonts.mono },
  switcher: { paddingHorizontal: Layout.gutter },
  edit: { gap: Spacing.sm, padding: Spacing.md, paddingBottom: Spacing.sm },
  input: { minHeight: 50, paddingHorizontal: Spacing.md, borderRadius: Layout.groupRadius, backgroundColor: Colors.elevatedBg, color: Colors.white, fontSize: Type.body.fontSize },
})
