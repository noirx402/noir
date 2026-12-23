import { ReactNode, createContext, useContext, Children, isValidElement, cloneElement, ReactElement, useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, StyleProp, ViewStyle, TextStyle, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { PressableScale } from '@/components/brand/PressableScale'
import { Colors, Spacing, Fonts, Type, Layout, FontScaleCap } from '@/constants/theme'

/**
 * THE list primitives for the whole app, in the iOS idiom (DESIGN.md §6).
 *
 * - `ListSection` — inset-grouped section: rounded block with an
 *   optional header above and footer below. Rows inside get 16dp insets and
 *   hairline separators that start at the text, like iOS Settings.
 *   (`raised` = lighter fill, for sections inside a sheet.)
 * - `ListRow` — icon tile · title/subtitle · value(/valueSub) · chevron.
 * - `KeyValueRow` — label left / value right; value wraps (mono values stay on
 *   one line, shortened in the middle); `copy` adds tap-to-copy.
 * - `ListControl` — a labelled control (Segmented, slider…) inside a section.
 * - `PageTitle`, `SectionLabel`, `TextAction`, `IconTile`.
 *
 * Rows also work on their own (plain list on black): no box, inset hairlines.
 *
 * Legacy names kept as aliases: `Group`/`GroupedSection`/`ListGroup` =
 * ListSection, `GroupRow` = ListRow, `GroupValueRow`/`GroupedRow` = KeyValueRow,
 * `GroupControl` = ListControl.
 */

/** Set when the row sits inside a `ListSection` (grouped mode). */
const GroupedContext = createContext<{ grouped: boolean; raised: boolean }>({ grouped: false, raised: false })

const TILE = Layout.iconTile
const TILE_GAP = 12

/** Large left-aligned title for tab roots (Wallet, Agents, Browse, Settings). */
export function PageTitle({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return (
    <View style={styles.pageTitle}>
      <View style={styles.flex}>
        <Text style={styles.pageTitleText} accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{title}</Text>
        {!!subtitle && <Text style={styles.pageSub}>{subtitle}</Text>}
      </View>
      {right ? <View style={styles.pageRight}>{right}</View> : null}
    </View>
  )
}

/**
 * Section header text (footnote, secondary label, sentence case).
 * `inset` adds the 16dp grouped inset — `ListSection` does this for you.
 */
export function SectionLabel({ title, right, inset }: { title: string; right?: ReactNode; inset?: boolean }) {
  return (
    <View style={[styles.section, inset && styles.sectionInset]}>
      <Text style={styles.sectionText} accessibilityRole="header" maxFontSizeMultiplier={FontScaleCap.row}>{title}</Text>
      {right}
    </View>
  )
}

/**
 * Inset-grouped section (iOS Settings style). Put `ListRow`s / `KeyValueRow`s
 * (or any content) inside. The last row's separator is dropped automatically.
 */
export function ListSection({ header, headerRight, footer, children, style, first, raised }: {
  header?: string
  headerRight?: ReactNode
  footer?: string
  children: ReactNode
  style?: StyleProp<ViewStyle>
  /** Drop the top margin (first section on a screen). */
  first?: boolean
  /** Lighter fill — for a section inside a sheet. */
  raised?: boolean
}) {
  const items = Children.toArray(children).filter(isValidElement) as ReactElement<{ last?: boolean }>[]
  const lastIdx = items.length - 1
  return (
    <View style={[first ? null : styles.sectionGap, style]}>
      {!!header && <SectionLabel title={header} right={headerRight} inset />}
      <GroupedContext.Provider value={{ grouped: true, raised: !!raised }}>
        <View style={[styles.group, raised && styles.groupRaised]}>
          {/* The 1px overhang is clipped by the group, so a last row that is
              wrapped in its own component still loses its separator. */}
          <View style={styles.groupInner}>
            {items.map((child, i) =>
              i === lastIdx && (child.type === ListRow || child.type === KeyValueRow || child.type === ListControl)
                ? cloneElement(child, { last: true })
                : child
            )}
          </View>
        </View>
      </GroupedContext.Provider>
      {!!footer && <Text style={styles.footer} maxFontSizeMultiplier={FontScaleCap.row}>{footer}</Text>}
    </View>
  )
}

/** Rounded-square icon tile (Settings style). With `color`, a ~18% tint of it and a glyph in it; otherwise neutral with a white glyph. */
export function IconTile({ icon, node, color, tileColor }: { icon?: keyof typeof Ionicons.glyphMap; node?: ReactNode; color?: string; tileColor?: string }) {
  const { grouped } = useContext(GroupedContext)
  const bg = tileColor ?? (color ? tint(color) : null) ?? (grouped ? Colors.elevatedBg : Colors.groupedBg)
  return (
    <View style={[styles.tile, { backgroundColor: bg }]}>
      {node ?? (icon ? <Ionicons name={icon} size={18} color={tileColor ? Colors.white : color ?? Colors.white} /> : null)}
    </View>
  )
}

interface ListRowProps {
  icon?: keyof typeof Ionicons.glyphMap
  /** Custom leading node. Rendered inside a tile when `iconColor`/`tileColor` is set, bare otherwise. */
  iconNode?: ReactNode
  /** Glyph colour; also tints the tile (~18%). Default: neutral tile, white glyph. */
  iconColor?: string
  /** Solid tile colour (iOS Settings style), white glyph. */
  tileColor?: string
  title: string
  titleColor?: string
  subtitle?: string
  subtitleMono?: boolean
  /** Alias of subtitleMono. */
  mono?: boolean
  subtitleColor?: string
  /** Right-hand text value (secondary label by default). */
  value?: string
  /** Second line under the value (unit, "Available …"). */
  valueSub?: string
  valueColor?: string
  /** Custom right-hand node (switch, chip, amount stack). */
  right?: ReactNode
  chevron?: boolean
  last?: boolean
  onPress?: () => void
  onLongPress?: () => void
  disabled?: boolean
  accessibilityLabel?: string
  style?: StyleProp<ViewStyle>
}

export function ListRow({
  icon, iconNode, iconColor, tileColor, title, titleColor = Colors.white, subtitle, subtitleMono, mono, subtitleColor,
  value, valueSub, valueColor = Colors.labelSecondary, right, chevron, last, onPress, onLongPress, disabled, accessibilityLabel, style,
}: ListRowProps) {
  const { grouped } = useContext(GroupedContext)
  // Large text wraps instead of cutting the title off.
  const titleLines = useWindowDimensions().fontScale > 1.15 ? 2 : 1
  const hasLead = !!(icon || iconNode)
  const tiled = !!icon || (!!iconNode && (!!iconColor || !!tileColor))
  const sepLeft = (grouped ? Layout.gutter : 0) + (hasLead ? TILE + TILE_GAP : 0)
  const a11yLabel = accessibilityLabel ?? [title, subtitle, value, valueSub].filter(Boolean).join(', ')
  const content = (
    <>
      {hasLead && (tiled
        ? <IconTile icon={icon} node={iconNode} color={iconColor} tileColor={tileColor} />
        : <View style={styles.leadNode}>{iconNode}</View>)}
      <View style={styles.body}>
        <Text style={[styles.title, { color: titleColor }]} numberOfLines={titleLines}>{title}</Text>
        {!!subtitle && (
          <Text style={[styles.sub, (subtitleMono || mono) && styles.mono, subtitleColor ? { color: subtitleColor } : null]} numberOfLines={subtitleMono || mono ? 1 : 2}>{subtitle}</Text>
        )}
      </View>
      {(!!value || !!valueSub) && (
        <View style={styles.valueCol}>
          {!!value && <Text style={[styles.value, { color: valueColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} maxFontSizeMultiplier={FontScaleCap.row}>{value}</Text>}
          {/* Shrinks first, then wraps at large text, so "Available 10,000.…" is never cut off. */}
          {!!valueSub && <Text style={styles.valueSub} numberOfLines={titleLines} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={FontScaleCap.row}>{valueSub}</Text>}
        </View>
      )}
      {right}
      {chevron && <Ionicons name="chevron-forward" size={16} color={Colors.labelTertiary} style={styles.chevron} />}
      {!last && <View style={[styles.separator, { left: sepLeft }]} />}
    </>
  )
  const rowStyle = [styles.row, grouped && styles.rowGrouped, subtitle || valueSub ? styles.rowTall : null, style]
  // Read-only rows are plain views, so a screen reader doesn't call them disabled buttons.
  if (!onPress && !onLongPress) {
    // A row holding a control (switch, picker) must not swallow it as one element.
    if (right) return <View style={rowStyle}>{content}</View>
    return <View style={rowStyle} accessible accessibilityLabel={a11yLabel}>{content}</View>
  }
  return (
    <PressableScale
      style={rowStyle}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      pressedOpacity={0.55}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      accessibilityLabel={a11yLabel}
    >
      {content}
    </PressableScale>
  )
}

/** Label / value line for details, reviews and receipts. */
export function KeyValueRow({ label, value, mono, copy, emphasis, valueStyle, last, right }: {
  label: string
  value?: string
  /** Monospace, one line, shortened in the middle (addresses, hashes). */
  mono?: boolean
  /** Copies this text on tap and shows a copy glyph. */
  copy?: string
  /** The number being agreed to: headline weight on both sides. */
  emphasis?: boolean
  valueStyle?: StyleProp<TextStyle>
  last?: boolean
  right?: ReactNode
}) {
  const { grouped } = useContext(GroupedContext)
  return (
    <View style={[styles.kv, grouped && styles.rowGrouped]}>
      <Text style={[styles.kvLabel, emphasis && styles.kvLabelEmphasis]} maxFontSizeMultiplier={FontScaleCap.row}>{label}</Text>
      {right ?? (copy
        ? <CopyValue text={value ?? copy} copy={copy} mono={mono} />
        : (
          <Text
            style={[styles.kvValue, mono && styles.kvMono, emphasis && styles.kvValueEmphasis, valueStyle]}
            numberOfLines={mono ? 1 : 4}
            ellipsizeMode={mono ? 'middle' : 'tail'}
            maxFontSizeMultiplier={FontScaleCap.row}
            selectable={mono}
          >
            {value}
          </Text>
        ))}
      {!last && <View style={[styles.separator, { left: grouped ? Layout.gutter : 0 }]} />}
    </View>
  )
}

/** Value + copy glyph; the glyph turns into a check for 1.5s after copying. */
function CopyValue({ text, copy, mono }: { text: string; copy: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const onPress = async () => {
    await Clipboard.setStringAsync(copy).catch(() => {})
    Haptics.selectionAsync().catch(() => {})
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1500)
  }
  return (
    <PressableScale style={styles.copy} onPress={onPress} hitSlop={11} accessibilityRole="button" accessibilityLabel={copied ? 'Copied' : `Copy ${text}`}>
      <Text style={[styles.kvValue, mono && styles.kvMono, styles.copyText]} numberOfLines={1} ellipsizeMode="middle" maxFontSizeMultiplier={FontScaleCap.row}>{text}</Text>
      <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={15} color={copied ? Colors.gold : Colors.labelSecondary} />
    </PressableScale>
  )
}

/** A control (e.g. a Segmented) inside a section, with a label (+ value) line above it. */
export function ListControl({ label, value, children, last }: { label: string; value?: string; children: ReactNode; last?: boolean }) {
  return (
    <View style={styles.control}>
      <View style={styles.controlHead}>
        <Text style={styles.controlLabel} numberOfLines={1}>{label}</Text>
        {!!value && <Text style={styles.controlValue} numberOfLines={1}>{value}</Text>}
      </View>
      {children}
      {!last && <View style={[styles.separator, { left: Layout.gutter }]} />}
    </View>
  )
}

/** Plain text button (secondary actions, "See all", destructive links). */
export function TextAction({ label, onPress, color = Colors.goldText, icon, disabled, center = true }: {
  label: string; onPress: () => void; color?: string; icon?: keyof typeof Ionicons.glyphMap; disabled?: boolean; center?: boolean
}) {
  return (
    <PressableScale style={[styles.textAction, center && styles.center, disabled && styles.dim]} onPress={onPress} disabled={disabled} pressedOpacity={0.4} accessibilityRole="button" accessibilityLabel={label}>
      {icon && <Ionicons name={icon} size={18} color={color} />}
      <Text style={[styles.textActionText, { color }]}>{label}</Text>
    </PressableScale>
  )
}

// ---- Legacy aliases (screens written against the earlier local primitives) ----
export const ListGroup = ListSection
export const Group = ListSection
export const GroupedSection = ListSection
export const GroupRow = ListRow
export const GroupValueRow = KeyValueRow
export const GroupedRow = KeyValueRow
export const GroupControl = ListControl
export type GroupedRowProps = Parameters<typeof KeyValueRow>[0]

/** ~18% tint of a #RRGGBB colour for icon tiles; null for anything else. */
function tint(hex: string): string | null {
  return /^#[0-9a-f]{6}$/i.test(hex) ? `${hex}2E` : null
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pageTitle: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm, paddingBottom: Spacing.sm, gap: Spacing.md },
  // Out of the row's height, so a tall control never pushes the title down.
  pageRight: { alignSelf: 'flex-end', justifyContent: 'center', height: 40, marginBottom: 0 },
  pageTitleText: { ...Type.largeTitle },
  pageSub: { ...Type.subhead, marginTop: 2 },

  section: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  sectionInset: { paddingHorizontal: Layout.gutter, paddingTop: 0 },
  sectionText: { ...Type.footnote },
  sectionGap: { marginTop: Layout.groupGap },
  group: { backgroundColor: Colors.groupedBg, borderRadius: Layout.groupRadius, overflow: 'hidden' },
  groupInner: { marginBottom: -StyleSheet.hairlineWidth },
  groupRaised: { backgroundColor: Colors.elevatedBg },
  footer: { ...Type.footnote, paddingHorizontal: Layout.gutter, paddingTop: Spacing.sm },

  row: { flexDirection: 'row', alignItems: 'center', gap: TILE_GAP, minHeight: Layout.rowHeight, paddingVertical: Spacing.sm },
  rowGrouped: { paddingHorizontal: Layout.gutter },
  rowTall: { minHeight: 60 },
  tile: { width: TILE, height: TILE, borderRadius: Layout.tileRadius, alignItems: 'center', justifyContent: 'center' },
  leadNode: { minWidth: TILE, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, minWidth: 0 },
  title: { ...Type.body },
  sub: { ...Type.footnote, marginTop: 1 },
  mono: { fontFamily: Fonts.mono },
  valueCol: { alignItems: 'flex-end', flexShrink: 1, maxWidth: '50%' },
  value: { ...Type.body, fontVariant: ['tabular-nums'] },
  valueSub: { ...Type.footnote, fontVariant: ['tabular-nums'], textAlign: 'right' },
  chevron: { marginLeft: -4, marginRight: -4 },
  separator: { position: 'absolute', right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: Colors.separator },

  kv: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: Spacing.md - 4, minHeight: Layout.rowHeightCompact, paddingVertical: 11 },
  kvLabel: { ...Type.body, color: Colors.labelSecondary, flexShrink: 1, maxWidth: '48%' },
  kvLabelEmphasis: { ...Type.headline },
  kvValue: { ...Type.body, flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  kvValueEmphasis: { fontWeight: '600' },
  kvMono: { fontFamily: Fonts.mono, fontSize: Type.subhead.fontSize },
  copy: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6, minHeight: 22 },
  copyText: { flex: 0, flexShrink: 1 },

  control: { paddingHorizontal: Layout.gutter, paddingVertical: 12, gap: Spacing.sm },
  controlHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 },
  controlLabel: { ...Type.subhead, color: Colors.white, flexShrink: 1 },
  controlValue: { ...Type.subhead, fontVariant: ['tabular-nums'], flexShrink: 0 },

  textAction: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  center: { justifyContent: 'center' },
  dim: { opacity: 0.4 },
  textActionText: { ...Type.body },
})
