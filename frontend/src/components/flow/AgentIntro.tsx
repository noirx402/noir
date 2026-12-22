import { useState } from 'react'
import { View, Text, StyleSheet, ScrollView, useWindowDimensions } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Ionicons } from '@expo/vector-icons'
import { Button } from '@/components/Button'
import { TextAction } from '@/components/ui/List'
import { Colors } from '@/constants/theme'
import { CARD_LIMITS } from '@/domain/x402'

const SEEN_KEY = 'noir.agentIntroSeen'

export async function agentIntroSeen(): Promise<boolean> {
  return (await AsyncStorage.getItem(SEEN_KEY)) === '1'
}
async function markAgentIntroSeen(): Promise<void> {
  await AsyncStorage.setItem(SEEN_KEY, '1')
}

type Page = { icon: keyof typeof Ionicons.glyphMap; title: string; body: string; points: string[] }

/** What a card agent is, in the words the rest of the app uses. Exported for tests. */
export const AGENT_INTRO_PAGES: Page[] = [
  {
    icon: 'key-outline',
    title: 'Each card gets its own agent',
    body: 'Linking a card creates a small payment key, the card’s agent, kept in this phone’s secure storage. It can only pay from the card’s tap balance.',
    points: [
      'Your main wallet key never touches the card or the agent.',
      'The card itself holds no money and no key. It only says which card was tapped.',
      'Noir never holds your keys or your funds.',
    ],
  },
  {
    icon: 'shield-checkmark-outline',
    title: 'Limits you choose, enforced on Stellar',
    body: 'You sign the agent’s limits when you link the card. The Stellar contract refuses any payment outside them, even if someone else has the card.',
    points: [
      `Pays with USDC (default) or XLM.`,
      `Starts at ${CARD_LIMITS.USDC.perPayment} USDC a payment and ${CARD_LIMITS.USDC.daily} a day (XLM: ${CARD_LIMITS.XLM.perPayment} and ${CARD_LIMITS.XLM.daily.toLocaleString()}).`,
      'The most a lost card can ever spend is its tap balance, within those limits.',
    ],
  },
  {
    icon: 'hand-left-outline',
    title: 'You stay in control',
    body: 'When someone taps your card on their phone, the request comes to this phone. You approve it unless you’ve set auto-approve for small amounts.',
    points: [
      'Change the limits or the token anytime on the card’s page.',
      'Freeze the card in one tap; unfreeze when you find it.',
      'Withdraw the tap balance, or revoke the card: everything returns to your main wallet.',
    ],
  },
]

/**
 * A three-page explainer of card agents, shown before the first link and
 * whenever the owner opens "How card agents work".
 *
 * Layout: the page content scrolls (so a small phone or a large font never
 * clips it) and the page dots + primary button stay pinned at the bottom.
 * The parent screen already pads for the bottom safe area.
 */
export function AgentIntro({ onDone }: { onDone: () => void }) {
  const [i, setI] = useState(0)
  const { height } = useWindowDimensions()
  const page = AGENT_INTRO_PAGES[i]
  const last = i === AGENT_INTRO_PAGES.length - 1
  const finish = () => { void markAgentIntroSeen(); onDone() }
  // Smaller art on short screens leaves room for the text.
  const iconSize = height < 700 ? 48 : 60

  return (
    <View style={styles.wrap}>
      <ScrollView
        key={i}
        style={styles.scroll}
        contentContainerStyle={styles.body}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.art} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Ionicons name={page.icon} size={iconSize} color={Colors.gold} />
        </View>
        <Text style={styles.step} accessibilityLabel={`Step ${i + 1} of ${AGENT_INTRO_PAGES.length}`}>
          {i + 1} / {AGENT_INTRO_PAGES.length}
        </Text>
        <Text style={styles.title} accessibilityRole="header">{page.title}</Text>
        <Text style={styles.text}>{page.body}</Text>
        <View style={styles.points}>
          {page.points.map((p) => (
            <View key={p} style={styles.point}>
              <Ionicons name="checkmark-circle" size={20} color={Colors.gold} style={styles.pointIcon} />
              <Text style={styles.pointText}>{p}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
      <View style={styles.footer}>
        <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {AGENT_INTRO_PAGES.map((_, n) => <View key={n} style={[styles.dot, n === i && styles.dotOn]} />)}
        </View>
        <Button
          label={last ? 'Got it, link a card' : 'Next'}
          icon={last ? undefined : 'arrow-forward'}
          iconPosition="right"
          onPress={last ? finish : () => setI(i + 1)}
          fullWidth
        />
        {/* Exactly one quiet action per page, so the button never jumps. */}
        {last
          ? <TextAction label="Back" color={Colors.mutedWhite} onPress={() => setI(i - 1)} />
          : <TextAction label="Skip" color={Colors.mutedWhite} onPress={finish} />}
      </View>
    </View>
  )
}

// TODO(design-tokens): iOS label colours; move to designTokens with the design-system pass.
const LABEL2 = 'rgba(235,235,245,0.6)'
const GROUPED = Colors.groupedBg

// Apple "welcome" page: centred symbol, title and lead; feature points below
// in a grouped panel; dots + filled button pinned at the bottom.
const styles = StyleSheet.create({
  wrap: { flex: 1 },
  scroll: { flex: 1 },
  body: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 16 },
  art: { alignSelf: 'center', marginBottom: 16 },
  step: { fontSize: 13, color: Colors.gold, fontWeight: '600', textAlign: 'center', marginBottom: 6, fontVariant: ['tabular-nums'] },
  title: { fontSize: 28, lineHeight: 34, fontWeight: '700', color: Colors.white, textAlign: 'center' },
  text: { fontSize: 17, lineHeight: 22, color: LABEL2, textAlign: 'center', marginTop: 8 },
  points: { marginTop: 24, gap: 14, padding: 16, borderRadius: 12, backgroundColor: GROUPED },
  point: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  pointIcon: { marginTop: 1 },
  pointText: { flex: 1, fontSize: 15, color: Colors.white, lineHeight: 20 },
  footer: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8, gap: 8 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 8, paddingBottom: 8 },
  dot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: 'rgba(235,235,245,0.3)' },
  dotOn: { backgroundColor: Colors.gold },
})
