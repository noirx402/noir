import { useState } from 'react'
import { View, Text, StyleSheet, Linking, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { useRouter, useLocalSearchParams } from 'expo-router'
import * as ImagePicker from 'expo-image-picker'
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
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={handleBarcodeScanned}
      />
      <View style={[styles.overlay, { paddingTop: insets.top + Spacing.sm }]}>
        <View style={styles.header}>
          <PressableScale style={styles.close} onPress={() => router.back()} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={26} color={Colors.white} />
          </PressableScale>
          <Text style={styles.headerTitle} accessibilityRole="header">Scan QR code</Text>
          <View style={styles.closeSpacer} />
        </View>
        <View style={styles.scanArea}>
          <View style={[styles.scanFrame, { width: frame, height: frame }]} />
          <Text style={styles.hint}>Point the camera at a QR Ph code, a Stellar address or a payment request</Text>
        </View>
        <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, Spacing.md) }]}>
          {photoError ? <Text style={styles.photoError} accessibilityLiveRegion="polite">{photoError}</Text> : null}
          <Button label="Choose from photos" icon="images-outline" variant="secondary" onPress={fromPhotos} accessibilityLabel="Choose a QR code from Photos" fullWidth />
        </View>
      </View>
    </View>
  )
}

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
  scanFrame: { borderWidth: 3, borderColor: Colors.gold, borderRadius: 24 },
  bottom: { alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Layout.gutter, paddingTop: Spacing.md, backgroundColor: Colors.surfaceBg },
  photoError: { ...Type.footnote, color: Colors.warning, textAlign: 'center' },
  hint: { ...Type.subhead, color: Colors.white, marginTop: Spacing.lg, maxWidth: 320, textAlign: 'center', paddingHorizontal: 12, paddingVertical: Spacing.sm, borderRadius: Layout.groupRadius, overflow: 'hidden', backgroundColor: Colors.overlay },
})
