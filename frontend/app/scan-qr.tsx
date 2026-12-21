import { useState } from 'react'
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { useRouter, useLocalSearchParams } from 'expo-router'
import * as ImagePicker from 'expo-image-picker'
import { scanFromURLAsync } from 'expo-camera'
import { parseQrPh } from '@/lib/qrph'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, FontSize, FontWeight, BorderRadius, Fonts } from '@/constants/theme'

export default function ScanQrRoute() {
  const router = useRouter()
  const [permission, requestPermission] = useCameraPermissions()
  const { mode } = useLocalSearchParams<{ mode?: string }>()
  const [scanned, setScanned] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)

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
      if (!found.length) { setPhotoError('No QR code found in that picture.'); return }
      handleData(found[0].data)
    } catch {
      setPhotoError('Couldn’t read that picture.')
    }
  }

  if (!permission) return null
  if (!permission.granted) {
    return (
      <View style={styles.container}>
        <View style={styles.permissionContent}>
          <Ionicons name="camera-outline" size={64} color={Colors.mutedWhite} />
          <Text style={styles.permissionTitle}>Camera Access Needed</Text>
          <Text style={styles.permissionDesc}>
            Noir needs camera access to scan QR codes and NFC tags for recipient addresses.
          </Text>
          <TouchableOpacity style={styles.button} onPress={requestPermission}>
            <Text style={styles.buttonLabel}>Grant Permission</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.cancelBtn} onPress={fromPhotos} accessibilityRole="button">
            <Text style={styles.photosLabel}>Choose from Photos</Text>
          </TouchableOpacity>
          {photoError ? <Text style={styles.photoError}>{photoError}</Text> : null}
          <TouchableOpacity style={styles.cancelBtn} onPress={() => router.back()}>
            <Text style={styles.cancelLabel}>Cancel</Text>
          </TouchableOpacity>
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
      <View style={styles.overlay}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel="Close"
          >
            <Ionicons name="close" size={28} color={Colors.white} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Scan QR code</Text>
          <View style={{ width: 28 }} />
        </View>
        <View style={styles.scanArea}>
          <View style={styles.scanFrame} />
          <Text style={styles.hint}>Point the camera at a QR Ph code, a Stellar address or a payment request</Text>
        </View>
        <View style={styles.bottom}>
          <TouchableOpacity style={styles.photosBtn} onPress={fromPhotos} accessibilityRole="button" accessibilityLabel="Choose a QR code from Photos">
            <Ionicons name="images-outline" size={20} color={Colors.white} />
            <Text style={styles.photosText}>Choose from Photos</Text>
          </TouchableOpacity>
          {photoError ? <Text style={styles.photoError}>{photoError}</Text> : null}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.black },
  permissionContent: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Spacing.xl, gap: Spacing.md },
  permissionTitle: { fontSize: FontSize.xl, fontWeight: FontWeight.bold, color: Colors.white },
  permissionDesc: { fontSize: FontSize.sm, color: Colors.mutedWhite, textAlign: 'center', lineHeight: 20 },
  button: { backgroundColor: Colors.gold, paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md, borderRadius: BorderRadius.md, marginTop: Spacing.md },
  buttonLabel: { fontSize: FontSize.md, fontWeight: FontWeight.bold, color: Colors.black },
  cancelBtn: { paddingVertical: Spacing.md },
  cancelLabel: { fontSize: FontSize.md, color: Colors.mutedWhite },
  overlay: { flex: 1, justifyContent: 'space-between', paddingTop: Spacing.xxl * 2 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.md },
  headerTitle: { fontFamily: Fonts.display, fontSize: 17, color: Colors.cream },
  scanArea: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  scanFrame: { width: 250, height: 250, borderWidth: 2, borderColor: Colors.gold, borderRadius: BorderRadius.lg },
  bottom: { alignItems: 'center', gap: Spacing.sm, paddingBottom: Spacing.xxl },
  photosBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 999, backgroundColor: Colors.midGrey },
  photosText: { fontSize: FontSize.sm, color: Colors.white },
  photosLabel: { fontSize: FontSize.md, color: Colors.gold },
  photoError: { fontSize: FontSize.sm, color: Colors.warning, textAlign: 'center' },
  hint: { fontSize: FontSize.sm, color: Colors.mutedWhite, marginTop: Spacing.lg, textAlign: 'center', paddingHorizontal: Spacing.xl },
})
