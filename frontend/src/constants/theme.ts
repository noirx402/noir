/**
 * Theme Constants
 * 
 * This file provides backward-compatible exports from the design tokens.
 * Prefer importing from designTokens.ts for new code.
 * 
 * @deprecated Use DesignTokens from '@/constants/designTokens' instead
 */

import { StyleSheet } from 'react-native'
import { DesignTokens } from './designTokens'

// Backward compatible color exports
export const Colors = {
  // Core surfaces (warm dark, anchored to gold hue ~80)
  black: DesignTokens.colors.special.black,
  darkGrey: DesignTokens.colors.surface.dark,
  surfaceBg: DesignTokens.colors.surface.bg,
  cardBg: DesignTokens.colors.surface.card,
  midGrey: DesignTokens.colors.surface.mid,
  lightGrey: DesignTokens.colors.surface.light,
  borderGrey: DesignTokens.colors.surface.border,

  // Text (warm-tinted neutrals)
  white: DesignTokens.colors.text.primary,
  offWhite: DesignTokens.colors.text.secondary,
  mutedWhite: DesignTokens.colors.text.tertiary,

  // Brand accent - gold
  gold: DesignTokens.colors.brand.gold,
  goldHi: DesignTokens.colors.brand.goldHi,
  goldDeep: DesignTokens.colors.brand.goldDeep,
  goldDim: DesignTokens.colors.brand.goldDim,
  cream: DesignTokens.colors.brand.cream,
  silver: DesignTokens.colors.brand.silver,

  // Semantic
  success: DesignTokens.colors.semantic.success,
  warning: DesignTokens.colors.semantic.warning,
  danger: DesignTokens.colors.semantic.danger,
  error: DesignTokens.colors.semantic.error,

  // Network chip colours (never brand gold)
  testnet: DesignTokens.colors.network.testnet,
  mainnet: DesignTokens.colors.network.mainnet,

  // Text/glyphs on a gold fill
  onGold: DesignTokens.colors.special.onGold,

  // Apple-style additions (iOS dark semantics) — prefer these in new code
  /** Gold at ~16%: tinted-button and selected-row background. */
  goldTint: DesignTokens.colors.brand.goldTint,
  /** Gold for links / text labels on dark. */
  goldText: DesignTokens.colors.brand.goldText,
  info: DesignTokens.colors.semantic.info,
  /** iOS secondaryLabel (same value as mutedWhite). */
  labelSecondary: DesignTokens.colors.label.secondary,
  /** iOS tertiaryLabel — chevrons, placeholders, hints. */
  labelTertiary: DesignTokens.colors.label.tertiary,
  labelQuaternary: DesignTokens.colors.label.quaternary,
  /** Grouped section / card surface (#1C1C1E). */
  groupedBg: DesignTokens.colors.surface.card,
  /** Elevated surface: sheets, popups, menus, segmented thumb (#2C2C2E). */
  elevatedBg: DesignTokens.colors.gradient.elevated,
  /** Hairline separator colour — use with StyleSheet.hairlineWidth. */
  separator: DesignTokens.colors.separator.hairline,
  separatorOpaque: DesignTokens.colors.separator.opaque,
  /** Translucent fills that work on any surface (inputs, tracks, chips). */
  fill: DesignTokens.colors.fill.primary,
  fillSecondary: DesignTokens.colors.fill.secondary,
  fillTertiary: DesignTokens.colors.fill.tertiary,
  fillQuaternary: DesignTokens.colors.fill.quaternary,
  /** Segmented-control thumb. */
  thumb: DesignTokens.colors.surface.thumb,
  /** Tab bar / toolbar material. */
  material: DesignTokens.colors.special.material,

  // Legacy aliases
  accentGreen: DesignTokens.colors.semantic.success,
  accentRed: DesignTokens.colors.semantic.danger,
  accentYellow: DesignTokens.colors.semantic.warning,
  overlay: DesignTokens.colors.special.overlay,
  overlayLight: DesignTokens.colors.special.overlayLight,
}

/** Gradient stops and near-black elevations. See DesignTokens.colors.gradient. */
export const Gradient = DesignTokens.colors.gradient

// Backward compatible spacing exports
export const Spacing = {
  xs: DesignTokens.spacing.xs,
  sm: DesignTokens.spacing.sm,
  md: DesignTokens.spacing.md,
  lg: DesignTokens.spacing.lg,
  xl: DesignTokens.spacing.xl,
  xxl: DesignTokens.spacing.xxl,
}

// Backward compatible font size exports
export const FontSize = {
  xs: DesignTokens.typography.size.xs,
  sm: DesignTokens.typography.size.sm,
  md: DesignTokens.typography.size.md,
  lg: DesignTokens.typography.size.lg,
  xl: DesignTokens.typography.size.xl,
  xxl: DesignTokens.typography.size.xxl,
  xxxl: DesignTokens.typography.size.xxxl,
  hero: DesignTokens.typography.size.hero,
}

/**
 * Dynamic Type caps.
 *
 * Text should scale with the user's system font size — that is the whole point
 * of the setting. But a few layouts are geometry-bound and simply clip at the
 * largest accessibility sizes: the fixed-diameter keypad keys, and the
 * label/value rows that must stay on one line to stay readable.
 *
 * Passing one of these as `maxFontSizeMultiplier` lets those elements grow as
 * far as they can and then stop, instead of either ignoring the setting
 * outright or overflowing. Everything else should stay uncapped.
 */
export const FontScaleCap = {
  /** Fixed-size circular controls (numeric keypad). */
  keypad: 1.3,
  /** Two-column label/value rows that must not wrap. */
  row: 1.4,
  /** Large display numerals that would otherwise push content off-screen. */
  display: 1.2,
}

// Backward compatible font weight exports
export const FontWeight = {
  regular: DesignTokens.typography.weight.regular,
  medium: DesignTokens.typography.weight.medium,
  semibold: DesignTokens.typography.weight.semibold,
  bold: DesignTokens.typography.weight.bold,
  heavy: DesignTokens.typography.weight.heavy,
}

// Backward compatible border radius exports
export const BorderRadius = {
  sm: DesignTokens.borderRadius.sm,
  md: DesignTokens.borderRadius.md,
  lg: DesignTokens.borderRadius.lg,
  xl: DesignTokens.borderRadius.xl,
  full: DesignTokens.borderRadius.full,
}

/**
 * Apple text styles (system font). Spread into a style:
 *   title: { ...Type.headline, color: Colors.white }
 * See DESIGN.md §4.
 */
export const Type = DesignTokens.textStyles

/** Layout metrics: gutters, row heights, radii, button + bar heights. */
export const Layout = {
  ...DesignTokens.layout,
  /** 1 physical pixel — use for every separator. */
  hairline: StyleSheet.hairlineWidth,
}

/**
 * Brand font families (Jost geometric sans; loaded in app/_layout via expo-font).
 * Brand moments only: the NOIR wordmark, splash/Welcome. UI text uses the
 * system font via `Type` (DESIGN.md §4).
 */
export const Fonts = {
  /** The wordmark face. Same as `display`. */
  brand: DesignTokens.fontFamily.display,
  display: DesignTokens.fontFamily.display,
  displayMd: DesignTokens.fontFamily.displayMd,
  displayRg: DesignTokens.fontFamily.displayRg,
  mono: DesignTokens.fontFamily.mono,
}
