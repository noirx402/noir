import { useState, useEffect, useMemo, useCallback } from 'react'
import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { PressableScale } from '@/components/brand/PressableScale'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { Colors, Spacing, BorderRadius, Layout, Type } from '@/constants/theme'
import { Button } from '@/components/Button'
import { ErrorMessage } from '@/components/ErrorMessage'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ListSection, ListRow } from '@/components/ui/List'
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
      <ScreenHeader variant="large" title="Check your phrase" onBackPress={onBack} />
      <ScrollView style={styles.flex} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <Text style={styles.lead}>Pick the word you wrote down for each number.</Text>

        <ListSection first>
          {indices.map((idx) => {
            const answer = answers[idx]
            return (
              <ListRow
                key={idx}
                title={`Word ${idx + 1}`}
                titleColor={Colors.labelSecondary}
                value={answer || 'Not picked'}
                valueColor={answer ? Colors.white : Colors.labelTertiary}
                right={answer ? <Ionicons name="close-circle" size={20} color={Colors.labelTertiary} /> : undefined}
                onPress={answer ? () => removeAnswer(idx) : undefined}
                accessibilityLabel={answer ? `Word ${idx + 1}, ${answer}. Clear` : `Word ${idx + 1}, not picked`}
              />
            )
          })}
        </ListSection>

        <View style={styles.wordPool}>
          {shuffledWords.map((word, i) => {
            const used = Object.values(answers).includes(word)
            return (
              <PressableScale
                key={`${word}-${i}`}
                style={[styles.wordChip, used && styles.wordChipUsed]}
                // 36dp chips, 8dp apart: 4dp of slop each way makes a 44dp target.
                hitSlop={4}
                onPress={() => !used && handleWordPress(word)}
                disabled={used}
                accessibilityLabel={word}
              >
                <Text style={styles.wordChipText}>{word}</Text>
              </PressableScale>
            )
          })}
        </View>
      </ScrollView>

      <View style={styles.footer}>
        {allAnswered && !isCorrect && (
          <ErrorMessage variant="inline" message="Some words don’t match. Tap a word in the list to clear it, then pick again." />
        )}
        <Button label="Continue" onPress={handleContinue} loading={continuing} disabled={!allAnswered || !isCorrect} fullWidth />
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.surfaceBg },
  flex: { flex: 1 },
  body: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.lg },
  lead: { ...Type.body, color: Colors.labelSecondary, marginBottom: Spacing.lg },
  wordPool: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.lg, justifyContent: 'center' },
  wordChip: { minHeight: 36, justifyContent: 'center', paddingHorizontal: Spacing.md, paddingVertical: Spacing.xs, borderRadius: BorderRadius.full, backgroundColor: Colors.midGrey },
  wordChipUsed: { opacity: 0.3 },
  wordChipText: { ...Type.subhead, color: Colors.white },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md },
})
