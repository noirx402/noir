import { useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Ionicons } from '@expo/vector-icons'
import { Button } from '@/components/Button'
import { TextAction } from '@/components/ui/List'
import { Colors, Fonts, FontSize, Spacing } from '@/constants/theme'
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
 */
export function AgentIntro({ onDone }: { onDone: () => void }) {
  const [i, setI] = useState(0)
  const page = AGENT_INTRO_PAGES[i]
  const last = i === AGENT_INTRO_PAGES.length - 1
  const finish = () => { void markAgentIntroSeen(); onDone() }

  return (
    <View style={styles.wrap}>
      <View style={styles.body}>
        <View style={styles.iconRing}>
          <Ionicons name={page.icon} size={34} color={Colors.gold} />
        </View>
        <Text style={styles.step} accessibilityLabel={`Step ${i + 1} of ${AGENT_INTRO_PAGES.length}`}>
          {i + 1} / {AGENT_INTRO_PAGES.length}
        </Text>
        <Text style={styles.title} accessibilityRole="header">{page.title}</Text>
        <Text style={styles.text}>{page.body}</Text>
        <View style={styles.points}>
          {page.points.map((p) => (
            <View key={p} style={styles.point}>
              <Ionicons name="checkmark-circle" size={18} color={Colors.gold} />
              <Text style={styles.pointText}>{p}</Text>
            </View>
          ))}
        </View>
      </View>
      <View style={styles.dots}>
        {AGENT_INTRO_PAGES.map((_, n) => <View key={n} style={[styles.dot, n === i && styles.dotOn]} />)}
      </View>
      <View style={styles.footer}>
        <Button label={last ? 'Got it, link a card' : 'Next'} onPress={last ? finish : () => setI(i + 1)} fullWidth />
        {!last && <TextAction label="Skip" color={Colors.mutedWhite} onPress={finish} />}
        {i > 0 && last && <TextAction label="Back" color={Colors.mutedWhite} onPress={() => setI(i - 1)} />}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  body: { flex: 1, paddingHorizontal: 24, justifyContent: 'center', gap: 12 },
  iconRing: {
    width: 72, height: 72, borderRadius: 36, alignSelf: 'center', alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: Colors.goldDim, backgroundColor: Colors.cardBg,
  },
  step: { color: Colors.mutedWhite, fontSize: FontSize.sm, textAlign: 'center' },
  title: { fontFamily: Fonts.display, fontSize: 24, color: Colors.cream, textAlign: 'center' },
  text: { fontSize: FontSize.md - 1, color: Colors.offWhite, textAlign: 'center', lineHeight: 22 },
  points: { marginTop: 8, gap: 12 },
  point: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  pointText: { flex: 1, fontSize: FontSize.md - 1, color: Colors.offWhite, lineHeight: 21 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 6, paddingVertical: 12 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.midGrey },
  dotOn: { width: 18, backgroundColor: Colors.gold },
  footer: { paddingHorizontal: 20, paddingTop: Spacing.sm, paddingBottom: Spacing.lg, gap: 4 },
})
