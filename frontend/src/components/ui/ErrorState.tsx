import { ReactNode, useState } from 'react'
import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { Button } from '@/components/Button'
import { TextAction } from '@/components/ui/List'
import { PressableScale } from '@/components/brand/PressableScale'
import { Colors, Spacing, Fonts, Type, Layout } from '@/constants/theme'

export type ErrorTone = 'danger' | 'warning' | 'neutral' | 'brand' | 'success'
const TONE: Record<ErrorTone, string> = {
  danger: Colors.danger, warning: Colors.warning, neutral: Colors.labelSecondary, brand: Colors.gold, success: Colors.success,
}

interface Action { label: string; onPress: () => void; icon?: keyof typeof Ionicons.glyphMap; loading?: boolean; disabled?: boolean }

interface ErrorStateProps {
  icon: keyof typeof Ionicons.glyphMap
  tone?: ErrorTone
  title: string
  message: string
  /** Optional block under the message (network tag, address, amounts). */
  children?: ReactNode
  primary?: Action
  secondary?: Action & { color?: string }
  /** Raw error text, shown behind a "Technical details" toggle. */
  details?: string
}

/**
 * One pattern for every error / blocked state (DESIGN.md → Errors):
 * inline icon · title · one sentence saying what happened and what to do ·
 * one primary action · an optional quiet secondary · technical details.
 */
export function ErrorState({ icon, tone = 'danger', title, message, children, primary, secondary, details }: ErrorStateProps) {
  const [open, setOpen] = useState(false)
  return (
    <View style={styles.wrap}>
      <ScrollView contentContainerStyle={styles.center} showsVerticalScrollIndicator={false} bounces={false}>
        <Ionicons name={icon} size={52} color={TONE[tone]} />
        <Text style={styles.title} accessibilityRole="header">{title}</Text>
        <Text style={styles.message}>{message}</Text>
        {children}
        {!!details && (
          <>
            <PressableScale style={styles.detailsToggle} onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityLabel={open ? 'Hide technical details' : 'Show technical details'}>
              <Text style={styles.detailsLink}>{open ? 'Hide details' : 'Technical details'}</Text>
            </PressableScale>
            {open && <Text style={styles.raw} selectable>{details}</Text>}
          </>
        )}
      </ScrollView>
      {(primary || secondary) && (
        <View style={styles.footer}>
          {primary && <Button label={primary.label} icon={primary.icon} onPress={primary.onPress} loading={primary.loading} disabled={primary.disabled} fullWidth />}
          {secondary && <TextAction label={secondary.label} onPress={secondary.onPress} color={secondary.color ?? Colors.goldText} disabled={secondary.disabled} />}
        </View>
      )}
    </View>
  )
}

/** Small network chip used inside error states ("Testnet" / "Mainnet"). */
export function NetworkTag({ network }: { network: 'testnet' | 'mainnet' }) {
  return (
    <View style={styles.tag}>
      <View style={[styles.tagDot, { backgroundColor: network === 'mainnet' ? Colors.mainnet : Colors.testnet }]} />
      <Text style={styles.tagText}>{network === 'mainnet' ? 'Mainnet' : 'Testnet'}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Layout.gutter + 8, gap: 8 },
  title: { ...Type.title2, textAlign: 'center', marginTop: 12 },
  message: { ...Type.body, color: Colors.labelSecondary, textAlign: 'center', maxWidth: 320 },
  detailsToggle: { minHeight: 44, justifyContent: 'center', marginTop: 4 },
  detailsLink: { ...Type.subhead, color: Colors.goldText },
  raw: { alignSelf: 'stretch', fontFamily: Fonts.mono, fontSize: 12, color: Colors.labelSecondary, backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, padding: Spacing.md - 4 },
  footer: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.md, gap: 4 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: Colors.fillTertiary, marginTop: 4 },
  tagDot: { width: 7, height: 7, borderRadius: 4 },
  tagText: { ...Type.footnote, color: Colors.white },
})
