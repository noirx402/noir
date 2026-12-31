/**
 * Popups — the one look for every dialog and bottom sheet in the app.
 *
 * - <Dialog>  centred card for decisions (confirm / notice / small forms)
 * - <Sheet>   bottom sheet for richer content (wallet list, signature request)
 * - <SignSheet> bottom sheet for anything that signs a transaction — the
 *   wallet-app convention: a signature request rises from the bottom with
 *   what you're signing, never a centred dialog
 * - popup.confirm() / popup.notice() / popup.sign()  imperative API backed by <PopupHost>,
 *   usable from any screen or plain module (replaces native Alert.alert,
 *   which renders as a stock Android box outside the brand).
 *
 * Both share one plain frame: a flat grouped surface, no border. Sheets close by swipe-down or backdrop tap (no ✕ / Cancel).
 * See DESIGN.md → "Popups".
 */
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import {
  View, Text, StyleSheet, Modal, Animated, Easing, Pressable, KeyboardAvoidingView, Platform, ScrollView, PanResponder,
  useWindowDimensions,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import { useReducedMotion } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Button } from '@/components/Button'
import { PressableScale } from '@/components/brand/PressableScale'
import { Colors, Spacing, FontScaleCap, Layout, Type } from '@/constants/theme'
import { GroupedRow, GroupedSection } from '@/components/ui/List'

export type PopupTone = 'brand' | 'danger' | 'success' | 'warning'

const TONE: Record<PopupTone, string> = {
  brand: Colors.gold,
  danger: Colors.danger,
  success: Colors.success,
  warning: Colors.warning,
}

export interface PopupDetail {
  label: string
  value: string
  mono?: boolean
  /** Semibold on its own row — for the number the user is actually agreeing to. */
  emphasis?: boolean
}

/* ─────────────────────────── shared pieces ─────────────────────────── */

/** Fade + (scale | slide) driver. Keeps the modal mounted through the exit. */
function usePresence(visible: boolean) {
  const reduced = useReducedMotion()
  const [mounted, setMounted] = useState(visible)
  const t = useRef(new Animated.Value(visible ? 1 : 0)).current

  useEffect(() => {
    if (visible) setMounted(true)
    const anim = Animated.timing(t, {
      toValue: visible ? 1 : 0,
      duration: reduced ? 0 : visible ? 260 : 180,
      easing: visible ? Easing.out(Easing.cubic) : Easing.in(Easing.quad),
      useNativeDriver: true,
    })
    anim.start(({ finished }) => {
      if (finished && !visible) setMounted(false)
    })
    return () => anim.stop()
  }, [visible, reduced, t])

  return { mounted, t }
}

function Backdrop({ t, onPress }: { t: Animated.Value; onPress?: () => void }) {
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: t }]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onPress} accessibilityLabel="Close" accessibilityRole="button" />
    </Animated.View>
  )
}

/** Plain elevated card shared by Dialog and Sheet — no gradient edge or glow. */
function Frame({ children, sheet }: { children: ReactNode; sheet?: boolean }) {
  return <View style={[styles.frame, sheet ? styles.sheetFrame : styles.dialogFrame]}>{children}</View>
}

/** Popup icon: drawn inline in its tone colour, no container. */
export function PopupIcon({ name, tone = 'brand' }: { name: keyof typeof Ionicons.glyphMap; tone?: PopupTone }) {
  return (
    <View style={styles.icon}>
      <Ionicons name={name} size={36} color={TONE[tone]} />
    </View>
  )
}

/**
 * What is being signed, as an Apple Pay-style grouped list: detail rows in one
 * inset-grouped block, then the number being agreed to (`emphasis`) as its own
 * total row. Mono values (addresses, hashes) stay on one line, shortened in
 * the middle; everything else wraps so nothing is cut off on a 360dp phone.
 */
export function PopupDetails({ rows }: { rows: PopupDetail[] }) {
  const plain = rows.filter((r) => !r.emphasis)
  const totals = rows.filter((r) => r.emphasis)
  return (
    <View style={styles.details}>
      {plain.length > 0 && (
        <GroupedSection raised style={styles.detailsSection}>
          {plain.map((r) => <GroupedRow key={r.label} label={r.label} value={r.value} mono={r.mono} />)}
        </GroupedSection>
      )}
      {totals.length > 0 && (
        <GroupedSection raised style={styles.totalSection}>
          {totals.map((r) => <GroupedRow key={r.label} label={r.label} value={r.value} mono={r.mono} emphasis />)}
        </GroupedSection>
      )}
    </View>
  )
}

/** Inline caution line (icon + text in the warning colour) — no box, DESIGN.md → Status. */
export function PopupWarning({ text, tone = 'warning' }: { text: string; tone?: PopupTone }) {
  return (
    <View style={styles.warning} accessibilityRole="alert">
      <Ionicons name="alert-circle" size={16} color={TONE[tone]} style={styles.warningIcon} />
      <Text style={[styles.warningText, { color: TONE[tone] }]} maxFontSizeMultiplier={FontScaleCap.row}>{text}</Text>
    </View>
  )
}

/* ─────────────────────────────── Dialog ─────────────────────────────── */

export interface DialogProps {
  visible: boolean
  onClose: () => void
  title: string
  message?: string
  icon?: keyof typeof Ionicons.glyphMap
  tone?: PopupTone
  details?: PopupDetail[]
  confirmLabel?: string
  /** `null` hides the secondary action (notices). */
  cancelLabel?: string | null
  onConfirm?: () => void
  confirmDisabled?: boolean
  loading?: boolean
  /** Extra content (e.g. an input) between the message and the actions. */
  children?: ReactNode
  /** Tap outside to dismiss. Ignored while loading. */
  dismissible?: boolean
}

export function Dialog({
  visible, onClose, title, message, icon, tone = 'brand', details,
  confirmLabel = 'Confirm', cancelLabel = 'Cancel', onConfirm, confirmDisabled, loading,
  children, dismissible = true,
}: DialogProps) {
  const { mounted, t } = usePresence(visible)
  const insets = useSafeAreaInsets()
  const { height } = useWindowDimensions()

  useEffect(() => {
    if (visible && tone === 'danger') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {})
  }, [visible, tone])

  if (!mounted) return null
  const close = () => { if (!loading) onClose() }
  const scale = t.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] })

  return (
    <Modal transparent visible animationType="none" statusBarTranslucent onRequestClose={close}>
      <KeyboardAvoidingView style={styles.center} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Backdrop t={t} onPress={dismissible ? close : undefined} />
        <Animated.View style={[styles.dialogWrap, { opacity: t, transform: [{ scale }] }]} accessibilityViewIsModal>
          <Frame>
            {/* With large text the message scrolls; the buttons stay on screen. */}
            <View style={[styles.dialogBody, { maxHeight: height - insets.top - insets.bottom - Spacing.xxl }]}>
              <ScrollView
                style={styles.dialogScroll}
                contentContainerStyle={styles.dialogScrollContent}
                bounces={false}
                keyboardShouldPersistTaps="handled"
              >
                <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={FontScaleCap.row}>{title}</Text>
                {!!message && <Text style={styles.message}>{message}</Text>}
                {details && details.length > 0 && <PopupDetails rows={details} />}
                {children}
              </ScrollView>
              <View style={styles.actions}>
                {onConfirm && (
                  <Button
                    label={confirmLabel}
                    variant={tone === 'danger' ? 'danger' : 'primary'}
                    onPress={onConfirm}
                    disabled={confirmDisabled}
                    loading={loading}
                    fullWidth
                  />
                )}
                {cancelLabel !== null && (
                  <PressableScale
                    style={styles.secondary}
                    onPress={close}
                    disabled={loading}
                    accessibilityRole="button"
                    accessibilityLabel={cancelLabel}
                  >
                    <Text style={styles.secondaryText}>{cancelLabel}</Text>
                  </PressableScale>
                )}
              </View>
            </View>
          </Frame>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

/* ─────────────────────────────── Sheet ──────────────────────────────── */

export interface SheetProps {
  visible: boolean
  onClose: () => void
  title?: string
  subtitle?: string
  icon?: keyof typeof Ionicons.glyphMap
  tone?: PopupTone
  children: ReactNode
  /** Pinned under the content (primary actions). */
  footer?: ReactNode
  dismissible?: boolean
}

export function Sheet({ visible, onClose, title, subtitle, icon, tone = 'brand', children, footer, dismissible = true }: SheetProps) {
  const insets = useSafeAreaInsets()
  const { height } = useWindowDimensions()
  const { mounted, t } = usePresence(visible)

  // Swipe down on the grabber or title to close.
  const drag = useRef(new Animated.Value(0)).current
  const closeRef = useRef<(() => void) | null>(null)
  closeRef.current = dismissible ? onClose : null
  useEffect(() => { if (visible) drag.setValue(0) }, [visible, drag])
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => !!closeRef.current && g.dy > 6 && g.dy > Math.abs(g.dx),
    onPanResponderMove: (_, g) => drag.setValue(Math.max(0, g.dy)),
    onPanResponderRelease: (_, g) => {
      if (closeRef.current && (g.dy > 90 || g.vy > 0.8)) closeRef.current()
      else Animated.timing(drag, { toValue: 0, duration: 160, useNativeDriver: true }).start()
    },
    onPanResponderTerminate: () => {
      Animated.timing(drag, { toValue: 0, duration: 160, useNativeDriver: true }).start()
    },
  })).current

  if (!mounted) return null
  const translateY = Animated.add(t.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }), drag)
  // Never taller than the screen minus the status bar: on a 360×785dp phone
  // with large text a signature request can outgrow it, so the content
  // scrolls and the Sign / Cancel footer stays at thumb reach.
  const maxHeight = height - insets.top - Spacing.lg

  return (
    <Modal transparent visible animationType="none" statusBarTranslucent onRequestClose={dismissible ? onClose : () => {}}>
      <KeyboardAvoidingView style={styles.bottom} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Backdrop t={t} onPress={dismissible ? onClose : undefined} />
        <Animated.View style={[styles.sheetWrap, { maxHeight, transform: [{ translateY }] }]} accessibilityViewIsModal onAccessibilityEscape={dismissible ? onClose : undefined}>
          <Frame sheet>
            <View style={[styles.sheetBody, { paddingBottom: Math.max(insets.bottom, Spacing.md) + Spacing.sm }]}>
              <View
                {...pan.panHandlers}
                style={styles.handleArea}
                accessible={dismissible}
                accessibilityRole="button"
                accessibilityLabel="Close"
                onAccessibilityTap={dismissible ? onClose : undefined}
              >
                <View style={styles.handle} />
              </View>
              {(!!title || !!icon) && (
                <View {...pan.panHandlers} style={styles.sheetHeader}>
                  {icon && <PopupIcon name={icon} tone={tone} />}
                  {!!title && <Text style={styles.title} accessibilityRole="header" maxFontSizeMultiplier={FontScaleCap.row}>{title}</Text>}
                </View>
              )}
              <ScrollView
                style={styles.sheetScroll}
                contentContainerStyle={styles.sheetScrollContent}
                bounces={false}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
              >
                {!!subtitle && <Text style={[styles.message, styles.sheetSubtitle]}>{subtitle}</Text>}
                {children}
              </ScrollView>
              {footer && <View style={styles.sheetFooter}>{footer}</View>}
            </View>
          </Frame>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

/* ───────────────────────────── SignSheet ────────────────────────────── */

export interface SignSheetProps {
  visible: boolean
  onClose: () => void
  onSign: () => void
  title: string
  message?: string
  icon?: keyof typeof Ionicons.glyphMap
  tone?: PopupTone
  details?: PopupDetail[]
  /** One caution line under the details (e.g. "Stellar payments are final"). */
  warning?: string
  signLabel?: string
  cancelLabel?: string
  loading?: boolean
}

/** Signature request: what is being signed, then Sign / Cancel at the thumb. */
export function SignSheet({
  visible, onClose, onSign, title, message, icon, tone = 'brand', details, warning,
  signLabel = 'Sign', cancelLabel = 'Cancel', loading,
}: SignSheetProps) {
  useEffect(() => {
    if (visible && tone === 'danger') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {})
  }, [visible, tone])
  const close = () => { if (!loading) onClose() }
  return (
    <Sheet
      visible={visible}
      onClose={close}
      title={title}
      subtitle={message}
      icon={icon}
      tone={tone}
      dismissible={!loading}
      footer={
        <>
          <Button
            label={signLabel}
            icon="create-outline"
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onPress={onSign}
            loading={loading}
            fullWidth
          />
          <PressableScale style={styles.secondary} onPress={close} disabled={loading} accessibilityRole="button" accessibilityLabel={cancelLabel}>
            <Text style={styles.secondaryText}>{cancelLabel}</Text>
          </PressableScale>
        </>
      }
    >
      {details && details.length > 0 ? <PopupDetails rows={details} /> : null}
      {!!warning && <PopupWarning text={warning} tone={tone === 'danger' ? 'danger' : 'warning'} />}
      <Text style={styles.signNote}>Signed with your wallet key on this phone.</Text>
    </Sheet>
  )
}

/* ───────────────────── imperative API + host ───────────────────── */

export interface ConfirmOptions {
  title: string
  message?: string
  /** popup.sign() only: a caution line under the details. */
  warning?: string
  icon?: keyof typeof Ionicons.glyphMap
  tone?: PopupTone
  details?: PopupDetail[]
  confirmLabel?: string
  cancelLabel?: string
}
export interface NoticeOptions {
  title: string
  message?: string
  icon?: keyof typeof Ionicons.glyphMap
  tone?: PopupTone
  details?: PopupDetail[]
  buttonLabel?: string
}

type Request =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: 'sign'; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: 'notice'; opts: NoticeOptions; resolve: (ok: boolean) => void }

let enqueue: ((r: Request) => void) | null = null

const DEFAULT_ICON: Record<PopupTone, keyof typeof Ionicons.glyphMap> = {
  brand: 'information-circle-outline',
  danger: 'warning-outline',
  success: 'checkmark',
  warning: 'alert-circle-outline',
}

/** App-wide popups. Resolves `false` when no host is mounted (unit tests). */
export const popup = {
  confirm(opts: ConfirmOptions): Promise<boolean> {
    return new Promise((resolve) => (enqueue ? enqueue({ kind: 'confirm', opts, resolve }) : resolve(false)))
  },
  /** Confirm something that signs a transaction — shown as a bottom sheet. */
  sign(opts: ConfirmOptions): Promise<boolean> {
    return new Promise((resolve) => (enqueue ? enqueue({ kind: 'sign', opts, resolve }) : resolve(false)))
  },
  notice(opts: NoticeOptions): Promise<void> {
    return new Promise((resolve) => (enqueue ? enqueue({ kind: 'notice', opts, resolve: () => resolve() }) : resolve()))
  },
}

/** Mount once at the root (app/_layout). Shows queued requests one at a time. */
export function PopupHost() {
  const [queue, setQueue] = useState<(Request & { id: number })[]>([])
  /** The request whose popup is open; null while one closes. */
  const [openId, setOpenId] = useState<number | null>(null)
  const lastId = useRef(0)
  const current = queue[0]
  const visible = !!current && openId === current.id

  useEffect(() => {
    enqueue = (r) => {
      const item = { ...r, id: ++lastId.current }
      setQueue((q) => [...q, item])
    }
    return () => { enqueue = null }
  }, [])

  useEffect(() => { if (current) setOpenId(current.id) }, [current])

  /** Answers request `id` only. */
  const finish = useCallback((id: number, ok: boolean) => {
    setOpenId((open) => (open === id ? null : open))
    // Resolve after the exit animation so a follow-up popup doesn't overlap.
    setTimeout(() => {
      setQueue((q) => {
        if (q[0]?.id !== id) return q
        q[0].resolve(ok)
        return q.slice(1)
      })
    }, 200)
  }, [])

  if (!current) return null
  const { id } = current
  if (current.kind === 'sign') {
    const so = current.opts
    return (
      <SignSheet
        key={id}
        visible={visible}
        onClose={() => finish(id, false)}
        onSign={() => finish(id, true)}
        title={so.title}
        message={so.message}
        icon={so.icon}
        tone={so.tone}
        details={so.details}
        warning={so.warning}
        signLabel={so.confirmLabel}
        cancelLabel={so.cancelLabel}
      />
    )
  }
  const o = current.opts
  const tone = o.tone ?? 'brand'
  const confirmLabel = current.kind === 'confirm'
    ? current.opts.confirmLabel ?? 'Confirm'
    : current.opts.buttonLabel ?? 'Done'
  const cancelLabel = current.kind === 'confirm' ? current.opts.cancelLabel ?? 'Cancel' : null

  return (
    <Dialog
      key={id}
      visible={visible}
      onClose={() => finish(id, false)}
      title={o.title}
      message={o.message}
      icon={o.icon ?? DEFAULT_ICON[tone]}
      tone={tone}
      details={o.details}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      onConfirm={() => finish(id, true)}
    />
  )
}

/* ─────────────────────────────── styles ─────────────────────────────── */

const styles = StyleSheet.create({
  backdrop: { backgroundColor: Colors.overlay },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.lg },
  bottom: { flex: 1, justifyContent: 'flex-end' },

  // Flat grouped surface: no border, no glow, no heavy shadow (HIG dark).
  frame: { backgroundColor: Colors.groupedBg, overflow: 'hidden' },
  dialogFrame: { borderRadius: Layout.sheetRadius },
  sheetFrame: { flexShrink: 1, borderTopLeftRadius: Layout.sheetRadius, borderTopRightRadius: Layout.sheetRadius },

  dialogWrap: { width: '100%', maxWidth: 340 },
  dialogBody: { paddingHorizontal: Layout.gutter, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  dialogScroll: { flexGrow: 0, flexShrink: 1 },
  dialogScrollContent: { alignItems: 'center' },

  icon: { marginBottom: Spacing.sm },

  title: { ...Type.title3, color: Colors.white, textAlign: 'center' },
  message: { ...Type.subhead, color: Colors.labelSecondary, textAlign: 'center', marginTop: Spacing.sm, maxWidth: 320 },

  details: { alignSelf: 'stretch' },
  detailsSection: { marginTop: Spacing.md },
  totalSection: { marginTop: Spacing.sm },
  warning: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 12, paddingHorizontal: Layout.gutter },
  warningIcon: { marginTop: 1 },
  warningText: { ...Type.footnote, flex: 1 },

  actions: { alignSelf: 'stretch', marginTop: Spacing.lg, gap: Spacing.xs },
  secondary: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { ...Type.body, color: Colors.goldText },

  sheetWrap: { width: '100%' },
  sheetBody: { flexShrink: 1, paddingHorizontal: Layout.gutter },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  sheetScrollContent: { paddingBottom: Spacing.xs },
  // Grabber: 36×5, tertiary label, like a UISheetPresentationController.
  handle: { alignSelf: 'center', width: Layout.grabberWidth, height: Layout.grabberHeight, borderRadius: 2.5, backgroundColor: Colors.labelTertiary, },
  // The whole strip is the swipe target, not just the 5dp pill.
  handleArea: { height: 28, paddingTop: 6, marginHorizontal: -Layout.gutter },
  sheetHeader: { alignItems: 'center', paddingHorizontal: Spacing.sm },
  sheetSubtitle: { alignSelf: 'center' },
  sheetFooter: { marginTop: Spacing.md, gap: Spacing.xs },
  signNote: { ...Type.footnote, color: Colors.labelSecondary, textAlign: 'center', marginTop: 12 },
})
