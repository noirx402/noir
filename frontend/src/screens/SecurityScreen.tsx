import { useCallback, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, Switch } from 'react-native'
import { unlockCopy } from '@/lib/unlockCopy'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useFocusEffect, useRouter } from 'expo-router'
import { Colors, Spacing, Layout } from '@/constants/theme'
import { Button } from '@/components/Button'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useAppStore } from '@/store/useAppStore'
import { apiService } from '@/services/api'
import { usePreventScreenCapture } from 'expo-screen-capture'
import { useToast } from '@/components/ToastProvider'
import { hasPassword } from '@/services/appPassword'
import { ERASE_MESSAGE, eraseWallet } from '@/services/eraseWallet'
import { resetTo } from '@/lib/resetTo'
import { hasDeviceBiometrics, hasDeviceSecurity } from '@/services/biometrics'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ListSection, ListRow, ListControl } from '@/components/ui/List'
import { Segmented } from '@/components/ui/Segmented'

const TIMEOUT_OPTIONS = [30, 60, 120, 300]

export function SecurityScreen() {
  const router = useRouter()
  usePreventScreenCapture('security-settings')

  // The app-wide host, so a message survives the navigation away from here.
  const appToast = useToast()

  const {
    security,
    setBackgroundLockTimeoutSec,
    setDeviceUnlockEnabled,
  } = useAppStore()
  const [passwordSet, setPasswordSet] = useState(true)
  const [device, setDevice] = useState<{ secured: boolean; biometric: boolean }>({ secured: false, biometric: false })

  // Re-read on focus: the user may have just created a password, or added a
  // screen lock in system settings.
  useFocusEffect(useCallback(() => {
    let cancelled = false
    Promise.all([hasPassword(), hasDeviceSecurity(), hasDeviceBiometrics()]).then(([pw, secured, biometric]) => {
      if (cancelled) return
      setPasswordSet(pw)
      setDevice({ secured, biometric })
    })
    return () => { cancelled = true }
  }, []))
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const lock = security.backgroundLockTimeoutSec
  return (
    <SafeAreaView style={styles.container}>
      <ScreenHeader title="Security" onBackPress={() => router.back()} />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <ListSection header="Unlock" first>
          <ListRow
            icon="lock-closed"
            iconColor={Colors.gold}
            title="Wallet password"
            subtitle={passwordSet ? 'Used to unlock Noir' : 'Not set yet'}
            subtitleColor={passwordSet ? undefined : Colors.danger}
            value={passwordSet ? 'Change' : 'Create'}
            valueColor={Colors.goldText}
            onPress={() => router.push({ pathname: '/create-password', params: { from: 'settings' } })}
          />
          <ListRow
            icon={device.biometric ? 'finger-print' : 'phone-portrait-outline'}
            iconColor={Colors.gold}
            title="Phone unlock"
            subtitle={device.secured ? unlockCopy.securitySubtitle : unlockCopy.securityUnavailable}
            disabled={!device.secured}
            right={
              <Switch
                value={device.secured && security.deviceUnlockEnabled}
                onValueChange={setDeviceUnlockEnabled}
                disabled={!device.secured}
                trackColor={{ false: Colors.fill, true: Colors.gold }}
                thumbColor={Colors.white}
                accessibilityLabel="Phone unlock"
              />
            }
          />
          <ListControl label="Lock after leaving the app" value={lock < 60 ? `${lock}s` : `${lock / 60} min`}>
            <Segmented
              value={String(lock)}
              onChange={(v) => setBackgroundLockTimeoutSec(Number(v))}
              options={TIMEOUT_OPTIONS.map((sec) => ({ value: String(sec), label: sec < 60 ? `${sec}s` : `${sec / 60}m` }))}
            />
          </ListControl>
        </ListSection>

        <ListSection header="Keys">
          <ListRow icon="key" iconColor={Colors.gold} title="Recovery phrase & keys" subtitle="Phrase, wallet and card keys" chevron onPress={() => router.push('/settings/export-keys')} />
        </ListSection>

        <ListSection>
          <ListRow title="Delete all accounts" titleColor={Colors.danger} onPress={() => setShowDeleteConfirm(true)} />
        </ListSection>
      </ScrollView>

      <ConfirmDialog
        visible={showDeleteConfirm}
        title="Delete all accounts?"
        message={ERASE_MESSAGE}
        confirmLabel={deleting ? 'Deleting…' : 'Delete all accounts'}
        variant="danger"
        icon="trash-outline"
        onConfirm={async () => {
          setDeleting(true)
          // The local wipe proceeds either way — the keys are what matter — but
          // the user is told when the server copy was not confirmed deleted,
          // rather than being shown an unqualified success.
          let serverDeleted = true
          if (apiService.configured) try {
            await apiService.request('/auth/account', { method: 'DELETE' })
          } catch (e: any) {
            // 404: the server keeps no account for this wallet (Noir's hosted
            // gateway stores none), so there is nothing left to delete.
            serverDeleted = e?.status === 404
          }
          if (!serverDeleted) {
            appToast.error(
              'Deleted on this phone only',
              'The server could not be reached, so your account record may still exist. Check your connection and try again.',
            )
          }
          await eraseWallet()
          resetTo(router, '/onboarding')
        }}
        onCancel={() => {
          setShowDeleteConfirm(false)
          setDeleting(false)
        }}
        loading={deleting}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.xxl },
})
