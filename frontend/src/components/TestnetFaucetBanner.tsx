import { useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { Button } from '@/components/Button'
import { Colors, Spacing, Type, Layout } from '@/constants/theme'
import { useAppStore } from '@/store/useAppStore'
import { stellarService } from '@/services/stellar-service'
import { refreshStoredBalance } from '@/lib/refreshBalance'

export function TestnetFaucetBanner() {
  const { user, balance, network } = useAppStore()
  const [funding, setFunding] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [failed, setFailed] = useState(false)

  if (network !== 'testnet' || balance.xlm > 0 || dismissed || !user?.stellarPublicKey) {
    return null
  }

  const handleFund = async () => {
    if (!user?.stellarPublicKey) return
    setFunding(true)
    setFailed(false)
    // A failed request keeps the banner, so there is something to retry.
    try {
      const success = await stellarService.fundAccount(user.stellarPublicKey)
      if (success) {
        // Funding worked; a failed balance read afterwards keeps the stored
        // balance (Home refreshes it) instead of writing a false 0.
        await refreshStoredBalance(user.stellarPublicKey)
        setDismissed(true)
      } else {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setFunding(false)
    }
  }

  return (
    <View style={styles.banner}>
      <View style={styles.tile}><Ionicons name="water" size={18} color={Colors.testnet} /></View>
      <View style={styles.textWrap}>
        <Text style={styles.title}>Empty Testnet wallet</Text>
        <Text style={[styles.subtitle, failed && styles.failed]} accessibilityLiveRegion="polite">{failed ? 'That didn’t work. Try again.' : 'Get free test XLM to try Noir'}</Text>
      </View>
      <Button label={funding ? 'Funding…' : 'Get XLM'} size="small" variant="tinted" onPress={handleFund} disabled={funding} accessibilityLabel="Get free test XLM" />
    </View>
  )
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: Layout.gutter, borderRadius: Layout.groupRadius, backgroundColor: Colors.groupedBg, marginBottom: Spacing.md },
  tile: { width: Layout.iconTile, height: Layout.iconTile, borderRadius: Layout.tileRadius, backgroundColor: `${Colors.testnet}2E`, alignItems: 'center', justifyContent: 'center' },
  textWrap: { flex: 1, minWidth: 0 },
  title: { ...Type.subhead, color: Colors.white, fontWeight: '600' },
  subtitle: { ...Type.footnote, marginTop: 1 },
  failed: { color: Colors.warning },
})
