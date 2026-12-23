import { useState } from 'react'
import { View, Text, StyleSheet, Linking, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { useRouter, useLocalSearchParams } from 'expo-router'
import * as ImagePicker from 'expo-image-picker'
import * as Clipboard from 'expo-clipboard'
import { scanFromURLAsync } from 'expo-camera'
import { parseQrPh } from '@/lib/qrph'
import { readPaymentQr } from '@/lib/paymentQr'
import { stellarService } from '@/services/stellar-service'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'
import { Button } from '@/components/Button'
import { TextAction } from '@/components/ui/List'
import { PressableScale } from '@/components/brand/PressableScale'

export default function ScanQrRoute() {
  const router = useRouter()
  const [permission, requestPermission] = useCameraPermissions()
  const { mode } = useLocalSearchParams<{ mode?: string }>()
  const [scanned, setScanned] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [torch, setTorch] = useState(false)
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  // Square viewfinder that leaves 48dp either side on a 360dp phone.
  const frame = Math.min(260, width - 96)

  /**
   * One place for every scanned text. A QR Ph code is a peso payment: open
   * Pay QR Ph. Anything else goes back to Send as before (or, from the home
   * scan button, opens Send with it).
   */
  const handleData = (data: string) => {
    if (scanned) return
    setScanned(true)
    const text = data.trim()
    if (parseQrPh(text)) {
      router.replace({ pathname: '/pay-qrph', params: { qr: text } })
      return
    }
    // Refuse a code that can't be paid here (not Stellar, another network, a
    // memo Noir can't carry) on the scanner, and keep scanning.
    const read = readPaymentQr(text, { networkPassphrase: stellarService.passphrase })
    if ('error' in read) {
      setPhotoError(read.error)
      setTimeout(() => setScanned(false), 1500)
      return
    }
    setPhotoError(null)
    if (mode === 'pay') {
      router.replace({ pathname: '/send', params: { scannedAddress: text } })
      return
    }
    router.back()
    setTimeout(() => {
      router.setParams({ scannedAddress: text })
    }, 100)
  }

  /** Read a QR from a picture (a screenshot of a shop's QR, or the Simulator, which has no camera). */
  const fromPhotos = async () => {
    setPhotoError(null)
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 })
    if (picked.canceled || !picked.assets?.[0]?.uri) return
    try {
      const found = await scanFromURLAsync(picked.assets[0].uri, ['qr'])
      if (!found.length) { setPhotoError('No QR code found in that picture. Try a clearer one, cropped to the code.'); return }
      handleData(found[0].data)
    } catch {
      setPhotoError('Couldn’t open that picture. Try another one.')
    }
  }

  /** A copied address or payment link, read the same way as a scanned code. */
  const fromClipboard = async () => {
    setPhotoError(null)
    const text = (await Clipboard.getStringAsync().catch(() => '')).trim()
    if (!text) { setPhotoError('Nothing to paste. Copy an address or a payment link first.'); return }
    handleData(text)
  }

  if (!permission) return <View style={styles.container} />
  if (!permission.granted) {
    // Once denied for good, the system won't ask again: only Settings can turn it on.
    const blocked = !permission.canAskAgain
    return (
      <View style={[styles.permissionScreen, { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, Spacing.md) }]}>
        <View style={styles.permissionContent}>
          <Ionicons name="camera-outline" size={52} color={Colors.gold} />
          <Text style={styles.permissionTitle} accessibilityRole="header">Allow camera access</Text>
          <Text style={styles.permissionDesc}>
            Noir uses the camera only to scan QR codes: a Stellar address, a payment request or a QR Ph code.
            {blocked ? ' Turn on Camera for Noir in Settings, then come back.' : ''}
          </Text>
          {photoError ? <Text style={styles.photoError}>{photoError}</Text> : null}
        </View>
        <View style={styles.permissionFooter}>
          {blocked
            ? <Button label="Open Settings" icon="settings-outline" onPress={() => { Linking.openSettings().catch(() => {}) }} fullWidth />
            : <Button label="Allow camera" icon="camera-outline" onPress={requestPermission} fullWidth />}
          <TextAction label="Choose from photos" icon="images-outline" onPress={fromPhotos} />
          <TextAction label="Cancel" color={Colors.labelSecondary} onPress={() => router.back()} />
        </View>
      </View>
    )
  }

  const handleBarcodeScanned = ({ data }: { data: string }) => handleData(data)

  return (
    <View style={styles.container}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        enableTorch={torch}
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={handleBarcodeScanned}
      />
      <View style={[styles.overlay, { paddingTop: insets.top + Spacing.sm }]}>
        <View style={styles.header}>
          <PressableScale style={styles.close} onPress={() => router.back()} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={26} color={Colors.white} />
          </PressableScale>
          <Text style={styles.headerTitle} accessibilityRole="header">Scan to pay</Text>
          <View style={styles.closeSpacer} />
        </View>
        <View style={styles.scanArea}>
          <View style={{ width: frame, height: frame }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View style={[styles.corner, styles.cornerTL]} />
            <View style={[styles.corner, styles.cornerTR]} />
            <View style={[styles.corner, styles.cornerBL]} />
            <View style={[styles.corner, styles.cornerBR]} />
          </View>
          <Text style={styles.hint}>Point at a Stellar address, payment request or QR Ph code</Text>
        </View>
        <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, Spacing.md) }]}>
          {photoError ? <Text style={styles.photoError} accessibilityLiveRegion="polite">{photoError}</Text> : null}
          <View style={styles.tools}>
            <ScanTool icon="clipboard-outline" label="Paste" onPress={fromClipboard} accessibilityLabel="Paste a copied address or payment link" />
            <ScanTool icon="images-outline" label="Photos" onPress={fromPhotos} accessibilityLabel="Choose a QR code from Photos" />
            <ScanTool icon={torch ? 'flash' : 'flash-outline'} label="Light" active={torch} onPress={() => setTorch((t) => !t)} accessibilityLabel={torch ? 'Turn the light off' : 'Turn the light on'} />
          </View>
        </View>
      </View>
    </View>
  )
}

/** A round tool under the viewfinder: Paste, Photos, Light. */
function ScanTool({ icon, label, onPress, active, accessibilityLabel }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; active?: boolean; accessibilityLabel: string }) {
  return (
    <PressableScale style={styles.tool} onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={active === undefined ? undefined : { selected: active }}>
      <View style={[styles.toolDisc, active && styles.toolDiscActive]}>
        <Ionicons name={icon} size={24} color={active ? Colors.onGold : Colors.white} />
      </View>
      <Text style={styles.toolLabel}>{label}</Text>
    </PressableScale>
  )
}

const CORNER = 36
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  permissionScreen: { flex: 1, backgroundColor: Colors.surfaceBg },
  permissionContent: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Layout.gutter + 8, gap: Spacing.sm },
  permissionTitle: { ...Type.title2, color: Colors.white, textAlign: 'center', marginTop: Spacing.sm },
  permissionDesc: { ...Type.subhead, color: Colors.labelSecondary, textAlign: 'center', maxWidth: 320 },
  permissionFooter: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, gap: 4 },
  overlay: { flex: 1, justifyContent: 'space-between' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Layout.gutter },
  // The camera can show anything behind these, so each carries its own dark backing.
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.overlay },
  closeSpacer: { width: 44 },
  headerTitle: { ...Type.headline, paddingHorizontal: 12, paddingVertical: 6, borderRadius: Layout.groupRadius, overflow: 'hidden', backgroundColor: Colors.overlay },
  scanArea: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Layout.gutter },
  corner: { position: 'absolute', width: CORNER, height: CORNER, borderColor: Colors.gold },
  cornerTL: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4, borderTopLeftRadius: 20 },
  cornerTR: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4, borderTopRightRadius: 20 },
  cornerBL: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4, borderBottomLeftRadius: 20 },
  cornerBR: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4, borderBottomRightRadius: 20 },
  bottom: { alignItems: 'center', gap: Spacing.md, paddingHorizontal: Layout.gutter, paddingTop: Spacing.md },
  tools: { flexDirection: 'row', justifyContent: 'center', gap: Spacing.xl },
  tool: { alignItems: 'center', gap: Spacing.sm, minWidth: 64 },
  toolDisc: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.overlay },
  toolDiscActive: { backgroundColor: Colors.gold },
  toolLabel: { ...Type.caption1, color: Colors.white },
  photoError: { ...Type.footnote, color: Colors.warning, textAlign: 'center' },
  hint: { ...Type.subhead, color: Colors.white, marginTop: Spacing.lg, maxWidth: 320, textAlign: 'center', paddingHorizontal: 12, paddingVertical: Spacing.sm, borderRadius: Layout.groupRadius, overflow: 'hidden', backgroundColor: Colors.overlay },
})
