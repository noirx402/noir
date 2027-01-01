import '../global.css'
import 'react-native-get-random-values'
import 'expo-crypto'
import { guardedPath, isUnlocked, lockSession, rememberRoute, routeRedirect, takeRememberedRoute, walletStage } from '@/services/session'
import { Buffer } from 'buffer'

if (typeof global.Buffer === 'undefined') {
  ;(global as any).Buffer = Buffer
}

if (typeof global.Event === 'undefined') {
  class EventPolyfill {
    constructor(public type: string, public opts: any = {}) {
      this.bubbles = opts.bubbles ?? false
      this.cancelable = opts.cancelable ?? false
    }
    bubbles = false
    cancelable = false
    preventDefault() {}
    stopPropagation() {}
  }
  ;(global as any).Event = EventPolyfill as any
}
if (typeof (global as any).EventTarget === 'undefined') {
  class EventTargetPolyfill {
    private listeners: Record<string, Function[]> = {}
    addEventListener(type: string, cb: Function) {
      if (!this.listeners[type]) this.listeners[type] = []
      this.listeners[type].push(cb)
    }
    removeEventListener(type: string, cb: Function) {
      this.listeners[type] = (this.listeners[type] || []).filter((l) => l !== cb)
    }
    dispatchEvent(event: any) {
      (this.listeners[event.type] || []).forEach((cb) => cb(event))
    }
  }
  ;(global as any).EventTarget = EventTargetPolyfill as any
}

import { useEffect, useState, useRef } from 'react'
import { Stack, useRouter, usePathname, useSegments, useGlobalSearchParams } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { StyleSheet, AppState, Linking, View, AppStateStatus } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import * as SplashScreen from 'expo-splash-screen'
import { useFonts } from 'expo-font'
import * as Notifications from 'expo-notifications'
import { nfcService } from '@/services/nfc'
import { useAppStore } from '@/store/useAppStore'
import { apiService } from '@/services/api'
import { x402 } from '@/domain/x402'
import { isDeviceAuthInProgress } from '@/services/biometrics'
import { ToastProvider } from '@/components/ToastProvider'
import { PopupHost } from '@/components/popup/Popup'
import { Device } from '@/types'
import { logger } from '@/lib/logger'
import { Colors } from '@/constants/theme'
import { checkIncomingPayments, initNotifications, registerPaymentBackgroundTask, startBackgroundPolling } from '@/services/paymentNotifier'
import { startOwnerRelay } from '@/services/ownerRelay'
import { startTxMonitor, stopTxMonitor } from '@/services/txMonitor'
import { hasPassword, passwordKnown } from '@/services/appPassword'
import { walletService } from '@/services/wallet'
import { ensureActiveListed } from '@/services/accounts'
import { resetTo } from '@/lib/resetTo'

SplashScreen.preventAutoHideAsync()

/** Wallet keys are on this phone, even if the app's saved state was lost. */
let keysOnPhone = false
const currentStage = () =>
  walletStage({ onboarded: useAppStore.getState().isOnboarded, password: passwordKnown(), hasKeys: keysOnPhone })

let alertsAsked = false
/** Payment alerts. Asked for on Home, once there is a wallet to alert about. */
async function enableAlerts(): Promise<void> {
  if (alertsAsked) return
  alertsAsked = true
  try {
    await initNotifications()
    const { status } = await Notifications.requestPermissionsAsync()
    if (status !== 'granted') return
    // Received-payment alerts: record where each account is now, then
    // keep watching while backgrounded (poll) and closed (background task).
    void checkIncomingPayments()
    void registerPaymentBackgroundTask()
    const token = await Notifications.getExpoPushTokenAsync()
    await apiService.registerPushToken(token.data)
  } catch {
    // Deliberately silent: push notifications are an enhancement, and a
    // denied permission is a user choice, not a fault to report back.
  }
}

export default function RootLayout() {
  const router = useRouter()
  const [ready, setReady] = useState(false)
  // Brand face for titles and balances (Type.* in constants/designTokens). If
  // it isn't loaded, Android silently draws those styles in the system font.
  const [fontsLoaded, fontError] = useFonts({
    'Jost-Regular': require('../assets/fonts/Jost-Regular.ttf'),
    'Jost-Medium': require('../assets/fonts/Jost-Medium.ttf'),
    'Jost-SemiBold': require('../assets/fonts/Jost-SemiBold.ttf'),
  })
  // A failed load still lets the app render rather than hang on the splash.
  const fontsReady = fontsLoaded || !!fontError
  const setNfcSupported = useAppStore((s) => s.setNfcSupported)
  const setNfcUnavailableReason = useAppStore((s) => s.setNfcUnavailableReason)
  const security = useAppStore((s) => s.security)
  const appStateRef = useRef(AppState.currentState)

  useEffect(() => {
    async function init() {
      await useAppStore.persist.rehydrate()
      // What the route guard needs, before any screen can mount. A failed read
      // leaves the password "unknown", which the guard treats as locked.
      await hasPassword().catch(() => {})
      keysOnPhone = await walletService.loadKeys().then((k) => !!k, () => true)
      await ensureActiveListed().catch(() => {})
      const nfcOk = await nfcService.isSupported()
      setNfcSupported(nfcOk)
      setNfcUnavailableReason(nfcOk ? null : await nfcService.unavailableReason())

      // Sync devices against the on-chain device_registry contract.
      // Remove stale local devices that no longer exist on-chain, and add
      // any on-chain devices that aren't yet in local storage.
      try {
        const { devices, setDevices, user } = useAppStore.getState()
        if (user?.stellarPublicKey) {
          const onChain = await x402.getOnChainDevices(user.stellarPublicKey)

          // An empty chain read is ambiguous: it means either "this wallet has
          // no devices" or "the RPC did not answer properly". Pruning on that
          // would silently wipe every linked card from a bad read, so when the
          // chain says nothing and local state says something, keep local and
          // wait for a read that actually returns.
          const ambiguousEmptyRead = onChain.length === 0 && devices.length > 0
          if (ambiguousEmptyRead) {
            logger.warn('[on-chain sync] empty chain read with local devices present — keeping local state')
          } else {
            const chainHashes = new Set(onChain.map((d) => d.deviceUidHash))
            logger.debug(`[on-chain sync] ${onChain.length} devices on chain, ${devices.length} local`)

            // Drop local devices whose hash is gone from the chain
            const validLocal = devices.filter((d) => chainHashes.has(d.deviceUidHash))

            // Add on-chain devices missing locally
            const localHashes = new Set(validLocal.map((d) => d.deviceUidHash))
            const missing = onChain.filter((d) => !localHashes.has(d.deviceUidHash))
            const added = missing.map((d) => ({
              id: d.deviceUidHash.slice(0, 16),
              userId: user.id ?? 'restored',
              deviceUidHash: d.deviceUidHash,
              label: `Device ${d.deviceUidHash.slice(0, 6)}`,
              status: 'active' as const,
              agentPublicKey: d.agentPublicKey,
              dailySpendLimitCents: 500_000,
              accumulatedTodayCents: 0,
              lastTapAt: null,
              createdAt: d.createdAt || new Date().toISOString(),
            }))

            const merged = [...validLocal, ...added]
            if (merged.length !== devices.length) {
              logger.debug(`[on-chain sync] updating devices: ${devices.length} → ${merged.length}`)
              setDevices(merged)
            } else {
              logger.debug(`[on-chain sync] devices unchanged (${devices.length})`)
            }
          }
        }
      } catch (e: any) {
        logger.warn('[on-chain sync] failed:', e?.message)
      }

      // Agent registration sync: finish a link or limits save this phone
      // started that stopped halfway. Runs in the background (it may submit
      // transactions) so it never holds up the splash screen.
      void (async () => {
        try {
          const { devices } = useAppStore.getState()
          if (devices.length === 0) return
          const keys = await walletService.loadKeys()
          if (!keys?.stellarSecret) return
          const results = await x402.syncAgentRegistrations({ walletSecret: keys.stellarSecret, devices })
          for (const r of results) {
            if (r.outcome === 'registered') logger.debug(`[agent sync] registered agent for ${r.deviceUidHash.slice(0, 8)}`)
            else if (r.outcome !== 'ok') logger.warn(`[agent sync] ${r.deviceUidHash.slice(0, 8)} ${r.outcome} (${r.before}): ${r.reason ?? ''}`)
          }
        } catch (e: any) {
          logger.warn('[agent sync] failed:', e?.message)
        }
      })()

      setReady(true)
    }
    init()
  }, [])

  // Hide the native splash once the store and the brand fonts are ready, so
  // titles never flash in the system font first.
  useEffect(() => {
    if (ready && fontsReady) SplashScreen.hideAsync()
  }, [ready, fontsReady])

  // Received-payment alerts while the app is in the background but still running.
  useEffect(() => startBackgroundPolling(), [])
  // Taps on this phone's cards at another phone (payment-request relay).
  useEffect(() => startOwnerRelay(), [])

  // Tap and QR payments are queued with a hash; this confirms or fails them once the ledger closes.
  useEffect(() => { startTxMonitor(); return stopTxMonitor }, [])

  // Deep linking
  useEffect(() => {
    const handleDeepLink = (event: { url: string }) => {
      const url = event.url
      if (url.includes('noirwallet://activate')) {
        router.replace('/link-device')
      }
    }
    const subscription = Linking.addEventListener('url', handleDeepLink)
    return () => subscription.remove()
  }, [])

  // Route guard: a link or notification can open any screen at any time, also
  // over the lock screen. services/session.ts decides what each stage of the
  // wallet may show; anything else is covered at once and sent where it belongs.
  const pathname = usePathname()
  const segments = useSegments()
  const guardPath = guardedPath(pathname, segments)
  const guardParams = useRef<Record<string, string | string[] | undefined>>({})
  guardParams.current = useGlobalSearchParams()
  const redirect = ready && fontsReady ? routeRedirect(guardPath, currentStage(), isUnlocked()) : null
  useEffect(() => {
    // The Stack mounts only when both are ready; navigating earlier throws.
    if (!ready || !fontsReady) return
    const stage = currentStage()
    const to = routeRedirect(guardPath, stage, isUnlocked())
    if (to) {
      // A link opened the app on this screen: come back to it after unlocking.
      if (to === '/lock' && stage === 'complete') rememberRoute(guardPath, guardParams.current)
      resetTo(router, to)
      return
    }
    if (stage !== 'complete' || !isUnlocked() || !guardPath.startsWith('/(tabs)')) return
    void enableAlerts()
    const next = takeRememberedRoute()
    if (next) router.push(next as never)
  }, [ready, fontsReady, guardPath, router])

  // Auto-lock: decided on RETURN to the foreground, never by a timer firing
  // while the app is in use. Leaving the app records a timestamp; coming back
  // after more than `backgroundLockTimeoutSec` shows the lock. The system
  // unlock sheet itself backgrounds the app on Android, so that round-trip is
  // ignored, as is anything before setup is finished or already locked.
  const backgroundedAtRef = useRef<number | null>(null)
  useEffect(() => {
    const handleAppState = (nextState: AppStateStatus) => {
      const prev = appStateRef.current
      appStateRef.current = nextState
      if (isDeviceAuthInProgress()) return

      if (prev === 'active' && nextState === 'background') {
        backgroundedAtRef.current = Date.now()
        return
      }
      if (nextState !== 'active' || backgroundedAtRef.current == null) return

      const awayMs = Date.now() - backgroundedAtRef.current
      backgroundedAtRef.current = null
      if (currentStage() === 'complete' && isUnlocked() && awayMs >= security.backgroundLockTimeoutSec * 1000) {
        lockSession()
        resetTo(router, '/lock')
      }
    }
    const subscription = AppState.addEventListener('change', handleAppState)
    return () => subscription.remove()
  }, [security.backgroundLockTimeoutSec, router])

  if (!ready || !fontsReady) return null

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
      <ToastProvider>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, animation: 'fade' }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="onboarding" />
        <Stack.Screen name="lock" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="create-password" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="send" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
        <Stack.Screen name="receive" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
        <Stack.Screen name="scan-qr" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
        <Stack.Screen name="transactions" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="transaction/[id]" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="profile" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="seed-phrase" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="seed-verify" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="import-wallet" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/security" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/notifications" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="agent/[id]" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="token/add" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="token/[id]" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="agent-fund/[id]" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="card-proof/[id]" />
        <Stack.Screen name="card-pin/[id]" />
        <Stack.Screen name="setup-profile" options={{ animation: 'slide_from_right', gestureEnabled: false }} />
        <Stack.Screen name="link-device" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="receipt" options={{ animation: 'fade', gestureEnabled: false }} />
      </Stack>
      {/* Never show or accept taps on a screen the guard is about to leave. */}
      {redirect ? <View style={styles.cover} /> : null}
      <PopupHost />
      </ToastProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.surfaceBg },
  cover: { ...StyleSheet.absoluteFill, backgroundColor: Colors.surfaceBg },
})
