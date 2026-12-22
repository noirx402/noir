import { useRef, useState } from 'react'
import { View, Text, StyleSheet, Modal, Pressable, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import { PressableScale } from '@/components/brand/PressableScale'
import { useAppStore } from '@/store/useAppStore'
import { confirmNetworkSwitch } from '@/lib/networkSwitch'
import { Colors, Spacing, Gradient, Type, FontScaleCap } from '@/constants/theme'

type Net = 'testnet' | 'mainnet'

const MENU_WIDTH = 250

const NETWORKS: { key: Net; label: string; sub: string; color: string }[] = [
  { key: 'testnet', label: 'Testnet', sub: 'Test XLM · not real money', color: Colors.testnet },
  { key: 'mainnet', label: 'Mainnet', sub: 'Real XLM · payments are final', color: Colors.mainnet },
]

/**
 * Network chip + dropdown (Freighter / MetaMask style). The chip shows the
 * active network's dot and name; tapping opens a small menu anchored under it.
 * Choosing the other network still goes through confirmNetworkSwitch.
 * Network colours live only here — never on buttons (DESIGN.md → Color).
 */
export function NetworkPicker({ align = 'left', compact }: {
  align?: 'left' | 'right'
  /** Dot + name without the chevron, for the crowded Home bar. */
  compact?: boolean
}) {
  const network = useAppStore((s) => s.network) as Net
  const setNetwork = useAppStore((s) => s.setNetwork)
  const chip = useRef<View>(null)
  const [anchor, setAnchor] = useState<{ x: number; y: number; w: number } | null>(null)
  const active = NETWORKS.find((n) => n.key === network) ?? NETWORKS[0]
  const { width: windowWidth } = useWindowDimensions()
  // The menu never runs off a narrow screen: at most the window minus gutters,
  // anchored to the chip's left (or right) edge and clamped inside the window.
  const menuWidth = Math.min(MENU_WIDTH, windowWidth - Spacing.md * 2)
  const menuPos = anchor
    ? align === 'left'
      ? { left: Math.max(Spacing.md, Math.min(anchor.x, windowWidth - menuWidth - Spacing.md)) }
      : { right: Math.max(Spacing.md, windowWidth - (anchor.x + anchor.w)) }
    : null

  const open = () => {
    Haptics.selectionAsync().catch(() => {})
    chip.current?.measureInWindow((x, y, w, h) => setAnchor({ x, y: y + h + 6, w }))
  }
  const close = () => setAnchor(null)
  const choose = (net: Net) => {
    close()
    if (net !== network) confirmNetworkSwitch(net, () => setNetwork(net))
  }

  return (
    <>
      <View ref={chip} collapsable={false} style={styles.chipWrap}>
      <PressableScale
        style={[styles.chip, compact && styles.chipCompact]}
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`Network: ${active.label}. Change network`}
        accessibilityState={{ expanded: !!anchor }}
      >
        <View style={[styles.dot, { backgroundColor: active.color }]} />
        <Text style={styles.chipText} numberOfLines={1} maxFontSizeMultiplier={FontScaleCap.display}>{active.label}</Text>
        {!compact && <Ionicons name={anchor ? 'chevron-up' : 'chevron-down'} size={13} color={Colors.mutedWhite} />}
      </PressableScale>
      </View>

      <Modal transparent visible={!!anchor} animationType="fade" onRequestClose={close} statusBarTranslucent>
        <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Close network menu" />
        {anchor && (
          <View
            style={[styles.menu, { top: anchor.y, width: menuWidth }, menuPos]}
            accessibilityRole="menu"
          >
            {NETWORKS.map((n, i) => {
              const on = n.key === network
              return (
                <PressableScale
                  key={n.key}
                  style={[styles.item, i > 0 && styles.itemDivider]}
                  onPress={() => choose(n.key)}
                  accessibilityRole="menuitem"
                  accessibilityState={{ selected: on }}
                >
                  <View style={[styles.dotLg, { backgroundColor: n.color }]} />
                  <View style={styles.itemText}>
                    <Text style={styles.itemLabel}>{n.label}</Text>
                    <Text style={styles.itemSub}>{n.sub}</Text>
                  </View>
                  {on && <Ionicons name="checkmark" size={18} color={Colors.gold} />}
                </PressableScale>
              )
            })}
          </View>
        )}
      </Modal>
    </>
  )
}

const styles = StyleSheet.create({
  // flex-start so the chip hugs its text in a column parent; the 5dp vertical
  // padding brings the 34dp chip's touch area to 44dp.
  chipWrap: { alignSelf: 'flex-start', paddingVertical: 5 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    minHeight: 34, paddingHorizontal: 12, borderRadius: 999, backgroundColor: Colors.fillTertiary,
  },
  chipCompact: { paddingHorizontal: 10 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  chipText: { ...Type.footnote, color: Colors.white, fontWeight: '500' },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: Colors.overlayLight },
  menu: {
    // iOS context menu: elevated surface, 13dp corners, soft shadow, no border.
    position: 'absolute', borderRadius: 13, overflow: 'hidden',
    backgroundColor: Gradient.elevated,
    shadowColor: Colors.black, shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.4, shadowRadius: 24, elevation: 12,
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: Spacing.md, paddingVertical: 12, minHeight: 52 },
  itemDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.separator },
  dotLg: { width: 10, height: 10, borderRadius: 5 },
  itemText: { flex: 1 },
  itemLabel: { ...Type.body },
  itemSub: { ...Type.footnote, marginTop: 1 },
})
