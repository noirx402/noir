import { View, Text, StyleSheet, Image } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { Button } from '@/components/Button'
import { Colors, Spacing, Layout, Type } from '@/constants/theme'

const NOIR_MARK = require('../assets/noir-mark.png')

export default function NotFoundScreen() {
  const router = useRouter()
  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.content}>
        <Image source={NOIR_MARK} style={styles.mark} resizeMode="contain" accessibilityLabel="Noir" />
        <Text style={styles.title} accessibilityRole="header">Nothing here</Text>
        <Text style={styles.description}>This page doesn’t exist or has moved. Your wallet is fine.</Text>
        <Button label="Back to wallet" onPress={() => router.replace('/(tabs)')} style={styles.button} />
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  content: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Layout.gutter + 8, gap: Spacing.sm },
  mark: { width: 72, height: 76, opacity: 0.9, marginBottom: Spacing.sm },
  title: { ...Type.title1, textAlign: 'center' },
  description: { ...Type.body, color: Colors.labelSecondary, textAlign: 'center' },
  button: { marginTop: Spacing.md, paddingHorizontal: Spacing.xl },
})
