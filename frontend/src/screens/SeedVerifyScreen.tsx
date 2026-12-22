import { colorWithOpacity } from '@/constants/designTokens'
import { useState, useEffect, useMemo, useCallback } from 'react'
import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, FontSize, FontWeight, BorderRadius, Fonts } from '@/constants/theme'
import { Button } from '@/components/Button'
import { usePreventScreenCapture } from 'expo-screen-capture'

interface SeedVerifyScreenProps {
  phrase: string[]
  onComplete: () => void
  onBack: () => void
}

function shuffle(arr: string[]): string[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function SeedVerifyScreen({ phrase, onComplete, onBack }: SeedVerifyScreenProps) {
  // The phrase words are on screen here too, so the same capture block applies.
  usePreventScreenCapture('seed-verify')

  const indices = useMemo(() => {
    const shuffled = [...Array(12).keys()].sort(() => Math.random() - 0.5)
    return shuffled.slice(0, 4)
  }, [])

  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [continuing, setContinuing] = useState(false)
  /** Instant feedback: show the loader, let it paint, then move on. */
  const handleContinue = () => {
    if (continuing) return
    setContinuing(true)
    setTimeout(onComplete, 50)
  }
  const [shuffledWords, setShuffledWords] = useState<string[]>([])

  useEffect(() => {
    const extra = ['abandon', 'ability', 'able', 'about', 'above', 'absent',
      'absorb', 'abstract', 'absurd', 'abuse', 'access', 'accident',
      'account', 'accuse', 'achieve', 'acid', 'acoustic', 'acquire',
      'across', 'act', 'action', 'actor', 'actress', 'actual',
    ]
    const pool = [...phrase]
    while (pool.length < 20) {
      const pick = extra[Math.floor(Math.random() * extra.length)]
      if (!pool.includes(pick)) pool.push(pick)
    }
    setShuffledWords(shuffle(pool))
  }, [phrase])

  const handleWordPress = useCallback((word: string) => {
    setAnswers((prev) => {
      const usedValues = Object.values(prev)
      if (usedValues.includes(word)) return prev
      const slot = indices.find((i) => !prev[i])
      if (slot === undefined) return prev
      return { ...prev, [slot]: word }
    })
  }, [indices])

  const removeAnswer = useCallback((idx: number) => {
    setAnswers((prev) => {
      const next = { ...prev }
      delete next[idx]
      return next
    })
  }, [])

  const allAnswered = indices.every((i) => answers[i])
  const isCorrect = indices.every((i) => answers[i] === phrase[i])

  return (
    <SafeAreaView style={styles.container}>
      <PressableScale onPress={onBack} style={styles.backBtn}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        accessibilityLabel="Go back"
      >
        <Ionicons name="chevron-back" size={26} color={Colors.white} />
      </PressableScale>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.title}>Confirm your phrase</Text>
        <Text style={styles.subtitle}>Pick the right word for each number.</Text>

        <View style={styles.prompts}>
          {indices.map((idx) => (
            <View key={idx} style={[styles.promptRow, answers[idx] && styles.promptRowFilled]}>
              <Text style={styles.promptNum}>Word #{idx + 1}</Text>
              <Text style={[styles.promptAnswer, !answers[idx] && styles.promptEmpty]}>
                {answers[idx] || '______'}
              </Text>
              {answers[idx] && (
                <PressableScale onPress={() => removeAnswer(idx)}
                  accessibilityLabel="Clear"
                >
                  <Ionicons name="close-circle" size={18} color={Colors.danger} />
                </PressableScale>
              )}
            </View>
          ))}
        </View>

        <View style={styles.wordPool}>
          {shuffledWords.map((word, i) => {
            const used = Object.values(answers).includes(word)
            return (
              <PressableScale
                key={`${word}-${i}`}
                style={[styles.wordChip, used && styles.wordChipUsed]}
                onPress={() => !used && handleWordPress(word)}
                disabled={used}
              >
                <Text style={[styles.wordChipText, used && styles.wordChipTextUsed]}>{word}</Text>
              </PressableScale>
            )
          })}
        </View>

        {allAnswered && !isCorrect && (
          <Text style={styles.errorText}>Some words are incorrect. Try again.</Text>
        )}

        <Button
          label={isCorrect ? 'Continue' : 'Confirm'}
          onPress={handleContinue}
          loading={continuing}
          disabled={!allAnswered || !isCorrect}
        />
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', marginLeft: Spacing.md, marginTop: Spacing.sm },
  scrollContent: { padding: Spacing.lg, paddingBottom: Spacing.xxl },

  title: { fontWeight: '700', fontSize: 28, lineHeight: 34, color: Colors.white, marginTop: Spacing.md },
  subtitle: { fontSize: 15, color: Colors.mutedWhite, marginTop: Spacing.sm, lineHeight: 22 },
  prompts: { gap: Spacing.sm, marginVertical: Spacing.xl },
  promptRow: { flexDirection: 'row', alignItems: 'center', minHeight: 52, borderBottomWidth: 1, borderBottomColor: Colors.midGrey, gap: Spacing.md },
  promptRowFilled: {},
  promptNum: { fontSize: 13, color: Colors.mutedWhite, width: 60 },
  promptAnswer: { flex: 1, fontSize: 17, color: Colors.white, fontWeight: FontWeight.semibold },
  promptEmpty: { color: Colors.mutedWhite, letterSpacing: 2 },
  wordPool: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.xl, justifyContent: 'center' },
  wordChip: { paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, borderRadius: BorderRadius.full, backgroundColor: Colors.midGrey },
  wordChipUsed: { opacity: 0.3, backgroundColor: Colors.midGrey },
  wordChipText: { fontSize: 15, color: Colors.white, fontWeight: FontWeight.medium },
  wordChipTextUsed: { color: Colors.mutedWhite },
  errorText: { fontSize: 15, color: Colors.danger, textAlign: 'center', marginBottom: Spacing.md },
})
