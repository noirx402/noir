/**
 * Design Tokens - Centralized design system constants
 * 
 * This file contains all the fundamental design values used throughout the app.
 * Import these tokens instead of hardcoding values to ensure consistency.
 * 
 * @see UI_UX_SPECS.md for detailed usage guidelines
 */

export const DesignTokens = {
  /**
   * Color System — iOS dark-mode semantics (Apple HIG) with one accent, Noir gold.
   * Pure black base, grouped surfaces one step up, label hierarchy 100/60/30%.
   */
  colors: {
    // Core surfaces (iOS systemBackground / secondarySystemGroupedBackground …)
    surface: {
      bg: '#000000',          // App background (systemBackground, dark)
      card: '#1C1C1E',        // Grouped list sections, cards (secondarySystemGroupedBackground)
      dark: '#000000',        // Deep backgrounds
      mid: '#1C1C1E',         // Filled controls on black: inputs, chips, action discs
      light: '#2C2C2E',       // Controls on a card/sheet, segmented thumb (tertiarySystemBackground)
      border: '#38383A',      // Opaque separator / outlines (opaqueSeparator)
      thumb: '#636366',       // Segmented-control thumb (systemGray2, dark)
    },

    /**
     * iOS fills — translucent, so they read correctly on black *and* on a
     * #1C1C1E card or #2C2C2E sheet. Prefer these for controls inside surfaces.
     */
    fill: {
      primary: 'rgba(120, 120, 128, 0.36)',   // Switch track off, slider track
      secondary: 'rgba(120, 120, 128, 0.32)', // Pressed rows, small controls
      tertiary: 'rgba(118, 118, 128, 0.24)',  // Inputs, search fields, segmented track
      quaternary: 'rgba(118, 118, 128, 0.18)',// Large filled areas
    },

    /** Hairline separators (draw at StyleSheet.hairlineWidth, inset to the text start). */
    separator: {
      hairline: 'rgba(84, 84, 88, 0.65)',     // separator
      opaque: '#38383A',                      // opaqueSeparator
    },

    // Text colours (opaque equivalents of iOS label colours on black)
    text: {
      primary: '#FFFFFF',     // label
      secondary: '#EBEBF5',   // near-white body on dark (rarely needed)
      tertiary: '#8E8E93',    // secondaryLabel (60%) — captions, values, inactive icons
      disabled: '#48484A',    // quaternary — disabled text
    },

    /** iOS label hierarchy, named the Apple way. Prefer these in new code. */
    label: {
      primary: '#FFFFFF',     // 100% — titles, values, row titles
      secondary: '#8E8E93',   // ~60% — subtitles, captions, trailing values
      tertiary: '#5A5A5F',    // ~30% — chevrons, placeholders, hints
      quaternary: '#3A3A3C',  // ~18% — disabled glyphs
    },
    
    // Brand & Accent Colors
    brand: {
      gold: '#C6A15B',        // Primary brand, CTAs (matches the logo's mid-gold)
      goldHi: '#D4A964',      // Faceted gold — highlight (gradients, glints)
      goldDeep: '#A57E3D',    // Faceted gold — shadow (gradient depth, pressed)
      goldDim: '#A98A43',     // Dimmed gold for secondary elements
      /** Tinted-button / selected-row background: gold at ~16% over black. */
      goldTint: 'rgba(198, 161, 91, 0.16)',
      /** Gold link/label text on dark — a touch lighter than the fill for legibility. */
      goldText: '#D4B271',
      cream: '#EDE4D0',       // Highlights, special text
      silver: '#CECCD0',      // USDC, secondary brand
    },
    
    // Semantic Colors
    // Semantic colours (iOS system colours, dark variants)
    semantic: {
      success: '#30D158',     // systemGreen
      warning: '#FF9F0A',     // systemOrange
      danger: '#FF453A',      // systemRed
      error: '#FF453A',       // Alias for danger
      info: '#0A84FF',        // systemBlue
    },
    
    // Network colours — only ever used in the network chip/menu, never on CTAs
    network: {
      testnet: '#7C93B5',     // cool steel: test money
      mainnet: '#30D158',     // green: real money
    },

    // Special Colors
    special: {
      overlay: 'rgba(0, 0, 0, 0.55)',
      overlayLight: 'rgba(0, 0, 0, 0.4)',
      overlayHeavy: 'rgba(0, 0, 0, 0.8)',
      /** Translucent tab bar / toolbar material (no native blur available). */
      material: 'rgba(22, 22, 24, 0.94)',
      goldGlow: 'rgba(198, 161, 91, 0.3)',
      black: '#000000',
      white: '#FFFFFF',
      /**
       * Text and glyphs sitting *on* a gold fill. Near-black with a gold tint
       * so it reads as part of the brand rather than as pure black on gold.
       */
      onGold: '#151107',
    },

    /**
     * Gradient stops and the near-black elevations between `surface.bg` and
     * `surface.card`. These were previously written as loose hex literals at
     * ~30 call sites, which is how the palette drifted out of the token file.
     */
    gradient: {
      /** Deepest stop — sits under `surface.bg`. */
      base: '#000000',
      /** Panel/metric fill, one step above the app background (= grouped cell). */
      raised: '#1C1C1E',
      /** Mid stop for card gradients. */
      mid: '#161618',
      /** Upper stop for card gradients. */
      high: '#1C1C1E',
      /** Elevated surface: popups, menus, sheets over black (tertiarySystemBackground). */
      elevated: '#2C2C2E',
      /** Highest dark stop, used for hero gradients. */
      peak: '#2C2C2E',
      /** Track fill behind progress bars. */
      track: '#2C2C2E',
      /** Divider colour (opaque separator). Draw at hairline width. */
      panel: '#38383A',
      /** Wallet-style card face (CardFace): warm top-left → near black. */
      cardTop: '#2A2520',
      cardMid: '#16140F',
      cardBottom: '#0C0B09',
      /** Hairline edge of a card face (gold at 35%). */
      cardEdge: 'rgba(198, 161, 91, 0.35)',
      /** Gold gradient highlight. */
      goldLight: '#E9C482',
      /** Gold gradient mid-shadow. */
      goldShade: '#8F6C33',
      /** Gold gradient deepest shadow. */
      goldDark: '#6E5327',
    },
  },

  /**
   * Brand Font Families
   * Jost — geometric, wide-tracked sans (Futura-class). Loaded in app/_layout via expo-font.
   * Body text intentionally stays on the system font (fontFamily omitted).
   */
  fontFamily: {
    display: 'Jost-SemiBold',   // Wordmark, headings, balance numerals
    displayMd: 'Jost-Medium',   // Eyebrows, labels, tab labels
    displayRg: 'Jost-Regular',  // Geometric body accents
    mono: 'monospace',          // Addresses, hashes
  },

  /**
   * Apple text styles (HIG type scale, system font — SF on iOS, Roboto on
   * Android). Spread these into a style: `[Type.headline, { color }]`.
   * Never combine with a Jost `fontFamily`.
   */
  textStyles: {
    largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' as const, color: '#FFFFFF' },
    title1: { fontSize: 28, lineHeight: 34, fontWeight: '700' as const, color: '#FFFFFF' },
    title2: { fontSize: 22, lineHeight: 28, fontWeight: '700' as const, color: '#FFFFFF' },
    title3: { fontSize: 20, lineHeight: 25, fontWeight: '600' as const, color: '#FFFFFF' },
    headline: { fontSize: 17, lineHeight: 22, fontWeight: '600' as const, color: '#FFFFFF' },
    body: { fontSize: 17, lineHeight: 22, fontWeight: '400' as const, color: '#FFFFFF' },
    callout: { fontSize: 16, lineHeight: 21, fontWeight: '400' as const, color: '#FFFFFF' },
    /** Secondary-label by default (descriptions under titles). */
    subhead: { fontSize: 15, lineHeight: 20, fontWeight: '400' as const, color: '#8E8E93' },
    footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400' as const, color: '#8E8E93' },
    caption1: { fontSize: 12, lineHeight: 16, fontWeight: '400' as const, color: '#8E8E93' },
    /** Alias of caption1. */
    caption: { fontSize: 12, lineHeight: 16, fontWeight: '400' as const, color: '#8E8E93' },
    caption2: { fontSize: 11, lineHeight: 13, fontWeight: '400' as const, color: '#8E8E93' },
    /** Hero balance — large and light, like Apple Wallet / Stocks. */
    display: { fontSize: 48, lineHeight: 56, fontWeight: '300' as const, letterSpacing: -0.5, color: '#FFFFFF', fontVariant: ['tabular-nums'] as ('tabular-nums')[] },
    /** Amounts in rows and reviews. */
    amount: { fontSize: 17, lineHeight: 22, fontWeight: '500' as const, color: '#FFFFFF', fontVariant: ['tabular-nums'] as ('tabular-nums')[] },
    /** Modifier: tabular figures for any number. */
    num: { fontVariant: ['tabular-nums'] as ('tabular-nums')[] },
  },

  /**
   * Layout metrics (iOS inset-grouped conventions on an 8-pt grid).
   */
  layout: {
    gutter: 16,             // Screen side margin
    rowHeight: 52,          // Standard list row (44 minimum)
    rowHeightCompact: 44,
    rowHeightTall: 64,      // Row with a subtitle / asset row
    groupRadius: 12,        // Inset-grouped section corner radius
    groupGap: 24,           // Space between grouped sections
    iconTile: 30,           // Leading rounded-square icon tile
    tileRadius: 8,
    buttonHeight: 50,
    buttonHeightSmall: 36,
    buttonRadius: 14,
    sheetRadius: 14,
    grabberWidth: 36,
    grabberHeight: 5,
    navBarHeight: 44,
    tabBarHeight: 52,
  },

  /**
   * Spacing System
   * Use these values for margins, padding, and gaps
   * Always use values from this system - never arbitrary numbers
   */
  spacing: {
    xs: 4,      // Tight spacing within components
    sm: 8,      // Related elements
    md: 16,     // Standard spacing (default)
    lg: 24,     // Section spacing
    xl: 32,     // Major sections
    xxl: 48,    // Screen-level spacing
  },

  /**
   * Typography System
   * Defines font sizes, weights, and line heights
   */
  typography: {
    // Font Sizes
    size: {
      xs: 12,       // Micro labels, captions
      sm: 14,       // Small labels
      md: 16,       // Body text (default)
      lg: 20,       // Large body text
      xl: 24,       // Card titles
      xxl: 32,      // Section headers, balance displays
      xxxl: 48,     // Page titles
      hero: 64,     // Large amounts, hero numbers
    },
    
    // Font Weights
    weight: {
      regular: '400' as const,    // Body text
      medium: '500' as const,     // Labels, secondary emphasis
      semibold: '600' as const,   // Subheadings
      bold: '700' as const,       // Headings, buttons
      heavy: '800' as const,      // Hero numbers, major emphasis
    },
    
    // Line Heights
    lineHeight: {
      tight: 1.2,      // Headings
      normal: 1.5,     // Body text
      relaxed: 1.8,    // Large body text
    },
    
    // Letter Spacing
    letterSpacing: {
      tight: -0.5,
      normal: 0,
      wide: 1,
      wider: 2,       // For uppercase labels
    },
  },

  /**
   * Border Radius System
   * Defines rounded corners for consistency
   */
  borderRadius: {
    sm: 8,        // Small elements (pills, chips)
    md: 12,       // Buttons, inputs
    lg: 16,       // Cards
    xl: 24,       // Large cards, modals
    full: 9999,   // Circular elements
  },

  /**
   * Shadow System
   * Elevation and depth
   */
  shadows: {
    // Card Shadow (Subtle)
    card: {
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.1,
      shadowRadius: 8,
      elevation: 2,
    },
    
    // Medium Elevation
    medium: {
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.15,
      shadowRadius: 12,
      elevation: 4,
    },
    
    // Gold Glow (Brand Moments)
    goldGlow: {
      shadowColor: '#C6A15B',
      shadowOffset: { width: 0, height: 0 },
      shadowOpacity: 0.4,
      shadowRadius: 16,
      elevation: 8,
    },
    
    // Success Glow
    successGlow: {
      shadowColor: '#3ED598',
      shadowOffset: { width: 0, height: 0 },
      shadowOpacity: 0.3,
      shadowRadius: 12,
      elevation: 6,
    },
    
    // Error Glow
    errorGlow: {
      shadowColor: '#FF5A5F',
      shadowOffset: { width: 0, height: 0 },
      shadowOpacity: 0.3,
      shadowRadius: 12,
      elevation: 6,
    },
  },

  /**
   * Animation System
   * Timing and easing for consistent motion
   */
  animation: {
    // Duration (in milliseconds)
    duration: {
      instant: 0,
      quick: 150,      // Micro-interactions (button press)
      normal: 300,     // Standard transitions (navigation)
      slow: 500,       // Emphasis animations (success states)
      slower: 800,     // Complex animations
    },
    
    // Easing functions
    easing: {
      easeInOut: 'ease-in-out',
      easeOut: 'ease-out',
      easeIn: 'ease-in',
      linear: 'linear',
    },
  },

  /**
   * Touch Target Sizes
   * Minimum sizes for interactive elements
   */
  touchTarget: {
    minimum: 44,      // Absolute minimum (WCAG)
    comfortable: 56,  // Recommended for primary actions
    large: 72,        // For prominent actions
  },

  /**
   * Icon Sizes
   * Standard sizes for icons
   */
  iconSize: {
    xs: 16,
    sm: 20,
    md: 24,
    lg: 32,
    xl: 48,
    xxl: 64,
  },

  /**
   * Opacity Levels
   * For consistent transparency
   */
  opacity: {
    invisible: 0,
    faint: 0.1,
    light: 0.15,
    medium: 0.3,
    strong: 0.6,
    heavy: 0.85,
    visible: 1,
  },

  /**
   * Z-Index Layers
   * For consistent layering
   */
  zIndex: {
    base: 0,
    dropdown: 100,
    sticky: 200,
    modal: 300,
    overlay: 400,
    toast: 500,
    tooltip: 600,
  },
}

/**
 * Helper function to get color with opacity
 * @param color - Hex color code
 * @param opacity - Opacity value (0-1)
 */
export function colorWithOpacity(color: string, opacity: number): string {
  const hex = color.replace('#', '')
  const r = parseInt(hex.substring(0, 2), 16)
  const g = parseInt(hex.substring(2, 4), 16)
  const b = parseInt(hex.substring(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${opacity})`
}

/**
 * Type exports for TypeScript
 */
export type ColorToken = typeof DesignTokens.colors
export type SpacingToken = typeof DesignTokens.spacing
export type TypographyToken = typeof DesignTokens.typography
export type BorderRadiusToken = typeof DesignTokens.borderRadius
