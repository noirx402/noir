import { useRef, useState } from 'react'
import { View, Text, StyleSheet, ScrollView, Image, useWindowDimensions, NativeSyntheticEvent, NativeScrollEvent } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import { PressableScale } from '@/components/brand/PressableScale'
import { NfcScanPulse } from '@/components/brand/NfcScanPulse'
import { Colors, Spacing, Type, Layout } from '@/constants/theme'
import { Button } from '@/components/Button'

const NOIR_MARK = require('../../assets/noir-mark.png')

interface Slide {
  key: string
  title: string
  body: string
  art: () => React.ReactElement
}

const SLIDES: Slide[] = [
  {
    key: 'keys',
    title: 'Your keys,\nyour wallet',
    body: 'Your Stellar keys are created and kept on this phone, behind your wallet password. Nobody else can move your funds, not even Noir.',
    art: () => (
      <View style={styles.artStage}>
        <Image source={NOIR_MARK} style={styles.mark} resizeMode="contain" />
        <View style={styles.badge}>
          <Ionicons name="shield-checkmark" size={14} color={Colors.gold} />
          <Text style={styles.badgeText}>On this phone</Text>
        </View>
      </View>
    ),
  },
  {
    key: 'tap',
    title: 'Tap a card\nto pay',
    body: 'Link an NFC card and it gets its own agent wallet. Tap the card on a phone and the agent signs the payment. No QR code needed.',
    art: () => (
      <View style={styles.artStage}>
        <NfcScanPulse size={220} />
      </View>
    ),
  },
  {
    key: 'limits',
    title: 'You stay\nin control',
    body: 'Every card pays through its own agent, enforced by a Stellar smart contract. Revoke a card anytime and its funds come back to you.',
    art: () => (
      <View style={styles.artStage}>
        <View style={styles.policyCard}>
          <PolicyLine icon="flash-outline" label="Pays your taps" value="Its own agent" />
          <PolicyLine icon="close-circle-outline" label="Revoke" value="Anytime" last />
        </View>
      </View>
    ),
  },
]

function PolicyLine({ icon, label, value, last }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string; last?: boolean }) {
  return (
    <View style={[styles.policyLine, !last && styles.policyLineBorder]}>
      <Ionicons name={icon} size={18} color={Colors.gold} />
      <Text style={styles.policyLabel}>{label}</Text>
      <Text style={styles.policyValue}>{value}</Text>
    </View>
  )
}

/** First-launch walkthrough shown before create / import. */
export function IntroScreen({ onDone }: { onDone: () => void }) {
  const { width, height } = useWindowDimensions()
  // Shorter art on short phones, so the text never runs off the page.
  const artHeight = Math.round(Math.min(260, height * 0.32))
  const scroller = useRef<ScrollView>(null)
  const [index, setIndex] = useState(0)
  const last = index === SLIDES.length - 1

  const onScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / width)
    if (i !== index) {
      setIndex(i)
      Haptics.selectionAsync().catch(() => {})
    }
  }

  const next = () => {
    if (last) return onDone()
    scroller.current?.scrollTo({ x: width * (index + 1), animated: true })
    setIndex(index + 1)
  }

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.topBar}>
          {!last && (
            <PressableScale onPress={onDone} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityRole="button" accessibilityLabel="Skip introduction">
              <Text style={styles.skip}>Skip</Text>
            </PressableScale>
          )}
        </View>

        <ScrollView
          ref={scroller}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={onScrollEnd}
          style={styles.pager}
        >
          {SLIDES.map((s) => (
            // Scrolls on its own when a large font makes a page taller than the screen.
            <ScrollView key={s.key} style={{ width }} contentContainerStyle={styles.slide} showsVerticalScrollIndicator={false} bounces={false}>
              <View style={[styles.artWrap, { height: artHeight }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{s.art()}</View>
              <Text style={styles.title} accessibilityRole="header">{s.title}</Text>
              <Text style={styles.body}>{s.body}</Text>
            </ScrollView>
          ))}
        </ScrollView>

        <View style={styles.footer}>
          <View style={styles.dots} accessible accessibilityLabel={`Page ${index + 1} of ${SLIDES.length}`}>
            {SLIDES.map((s, i) => (
              <View key={s.key} style={[styles.dot, i === index && styles.dotActive]} />
            ))}
          </View>
          <Button label={last ? 'Get started' : 'Next'} icon={last ? undefined : 'arrow-forward'} iconPosition="right" onPress={next} fullWidth />
        </View>
      </SafeAreaView>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  safe: { flex: 1 },
  topBar: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', paddingHorizontal: Layout.gutter, paddingVertical: Spacing.sm, minHeight: Layout.navBarHeight },
  skip: { ...Type.body, color: Colors.goldText },
  pager: { flex: 1 },
  slide: { flexGrow: 1, paddingHorizontal: Layout.gutter + 16, paddingVertical: Spacing.md, justifyContent: 'center' },
  artWrap: { alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.xl },
  artStage: { width: 240, height: 240, alignItems: 'center', justifyContent: 'center' },
  mark: { width: 104, height: 110 },
  badge: {
    flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: Spacing.lg,
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: Colors.goldTint,
  },
  policyCard: { width: 260 },
  badgeText: { ...Type.caption1, fontWeight: '600', color: Colors.goldText },
  policyLine: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.md },
  policyLineBorder: { borderBottomWidth: Layout.hairline, borderBottomColor: Colors.separator },
  policyLabel: { flex: 1, ...Type.subhead },
  policyValue: { ...Type.subhead, color: Colors.white, fontWeight: '600', fontVariant: ['tabular-nums'] },
  title: { ...Type.largeTitle },
  body: { ...Type.body, color: Colors.labelSecondary, marginTop: Spacing.sm },
  footer: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.md, gap: Spacing.lg },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 6 },
  // iOS page control: small round dots, the current one solid.
  dot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: Colors.labelTertiary },
  dotActive: { backgroundColor: Colors.white },
})
