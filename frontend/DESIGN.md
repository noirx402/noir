# Noir Wallet — Design System

The single source of truth for how every screen looks and behaves. Noir
follows **Apple's Human Interface Guidelines in dark mode**, with one accent:
Noir gold. Token values live in `src/constants/designTokens.ts` (re-exported
by `src/constants/theme.ts` as `Colors`, `Type`, `Layout`, `Spacing`, …);
this file says *how* to use them. Never hardcode a hex, font size, radius or
row height in a screen.

---

## 1. Brand in one line

A calm Stellar wallet with Apple's layout discipline (grouped lists, clear
hierarchy, generous spacing) in **Noir's own colours and type**: warm
near-black, neutral greys, gold where the eye should go, Jost for titles and
balances. Never swap in iOS system colours.

## 2. Logo

- The cat appears **only at brand moments**: app icon, splash, Welcome, intro,
  lock ("Welcome back"), loading (`VerifyingPulse`), empty brand states, 404.
- Always **flat on the background** — no ring, frame or glow.
- The **NOIR wordmark** (Jost, `Fonts.brand`) only on splash and Welcome
  (`brand/BrandMark`).
- Coins use their **real logos** via `TokenIcon` (issuer's stellar.toml logo;
  XLM = Stellar's mark white on black). Never draw a monogram or tinted glyph
  for a coin.

## 3. Color (Noir palette)

| Role | Token | Value | Use |
|---|---|---|---|
| Background | `Colors.surfaceBg` | `#0A0A0A` | Every screen |
| Grouped surface | `Colors.groupedBg` (= `cardBg`) | `#141414` | List sections, cards. Inputs and chips use `midGrey` `#1E1E1E` |
| Elevated | `Colors.elevatedBg` (= `Gradient.elevated`) | `#1E1E1E` | Menus, sections inside a sheet, tiles inside a section |
| Fills | `Colors.fill` / `fillSecondary` / `fillTertiary` / `fillQuaternary` | white at 16 / 12 / 8 / 5% | Controls that must read on any surface: chips, segmented track, inputs inside sheets, switch off-track |
| Separator | `Colors.separator` | `#3A3A3A` | **Hairline** (`Layout.hairline`), inset to the text start |
| Label | `Colors.white` | `#FFFFFF` | Titles, row titles, values |
| Secondary label | `Colors.labelSecondary` (= `mutedWhite`) | `#A9A9A9` | Subtitles, captions, trailing values, inactive tab |
| Tertiary label | `Colors.labelTertiary` | `#808080` | Chevrons, placeholders, page dots |
| Tint | `Colors.gold` | `#C6A15B` | Primary button fill, active tab, selected state, switch on |
| Tint text | `Colors.goldText` | `#D4A964` | Links, back chevron, plain/tinted button labels |
| Tint fill | `Colors.goldTint` | gold @ 16% | Tinted buttons, quick-action discs, selected chips, avatars |
| On gold | `Colors.onGold` | `#151107` | Text/glyphs on a gold fill |
| Status | `success` / `warning` / `danger` / `info` | `#3ED598` / `#F0B429` / `#FF5A5F` / `#4A90E2` | Status only, never decoration |
| Network | `testnet` / `mainnet` | `#7C93B5` / `#3ED598` | **Only** in the network chip & menu |

`cream` and `silver` are legacy brand tints — don't use them for UI text.
Roughly 70/20/10: black + grouped surfaces, white/secondary text, gold.

## 4. Typography — `Type` (Jost titles, system-font body)

Spread a style, then override colour if needed: `{ ...Type.headline, color: Colors.goldText }`.
Styles carry a default colour (white; `subhead`/`footnote`/`caption*` secondary).

| Style | Size/line | Weight | Use |
|---|---|---|---|
| `largeTitle` | 32/40 | Jost SemiBold | Tab-root titles (`PageTitle`), onboarding titles |
| `title1` | 28/36 | Jost SemiBold | Lock / hero titles |
| `title2` | 22/29 | Jost SemiBold | Error / empty / processing titles |
| `title3` | 20/27 | Jost SemiBold | Dialog titles, account name |
| `headline` | 17/22 | semibold | Nav-bar title, buttons, emphasised rows |
| `body` | 17/22 | regular | Row titles, values, paragraphs |
| `callout` | 16/21 | regular | Secondary paragraphs |
| `subhead` | 15/20 | regular | Descriptions, small buttons, segmented labels |
| `footnote` | 13/18 | regular | Section headers/footers, row subtitles |
| `caption1` / `caption2` | 12/16, 11/13 | regular | Quick-action and tab labels |
| `display` | 48/58 | Jost Medium | Hero balance; amount entry uses 56/68, card faces 36/44. Keep line height at 1.2× the size or Jost's commas clip |
| `amount` | 17/22 | medium, tabular | Amounts in rows |

**Amounts.** Lists and the Home balance use `formatListAmount` (`ui/format`):
always 2 decimals, cut rather than rounded up, `<0.01` when a balance is too
small to show. The token's own screen uses `formatFullAmount` (up to 7).
A balance still loading is `…`; one that couldn't be read is `—`, never `0.00`.

Sentence case everywhere. All numbers use tabular figures (`Type.num`).
Geometry-bound text takes `maxFontSizeMultiplier={FontScaleCap.*}`; everything
else scales freely (check at font scale 1.3).

## 5. Layout — `Layout`

- 16dp side margins (`Layout.gutter`), 8-pt grid (`Spacing`).
- **Inset-grouped lists**: sections are rounded 12dp `groupedBg` blocks, 24dp
  apart, header/footer in footnote secondary, inset 16dp.
- Rows: 52dp (44 min, 60 with a subtitle); leading 30dp rounded-square icon
  tile (8dp radius); trailing value + 16dp chevron in tertiary label.
- Tab roots: large title (`PageTitle`). Pushed screens: `ScreenHeader` —
  compact 17pt semibold centred title, gold back chevron.
- One primary action per screen, pinned at the bottom.
- Everything fits **360dp** wide and looks right at 390–430dp.

## 6. Components (use these, don't restyle locally)

| Need | Component |
|---|---|
| Buttons | `Button` — 50dp, radius 14. `primary` gold fill + dark label · `secondary`/`tinted` gold 16% + gold label · `gray` neutral fill · `ghost`/`plain` text · `danger` red · `success`. `size="small"` = 36dp. Spring press. |
| Lists | `ui/List`: `ListSection` (header/footer/`raised`/`first`), `ListRow` (icon tile — `iconColor` tint, gold by default — subtitle, `value`/`valueSub`, chevron, switch via `right`), `KeyValueRow` (wraps; `mono`, `copy`, `emphasis`), `ListControl` (label + control), `IconTile`, `PageTitle`, `SectionLabel`, `TextAction`. Legacy aliases: `Group`, `GroupedSection`, `GroupRow`, `GroupValueRow`, `GroupedRow`, `GroupControl`. |
| Card face | `ui/CardFace` — Wallet-style card (ISO ratio, fits 360dp) |
| Coins | `TokenIcon` (`tokenLogo()`); `brand/CurrencyToken` delegates to it |
| Mode pickers | `ui/Segmented` — 44dp segmented control (fill track, `Colors.thumb`) |
| Headers | `ScreenHeader` (`variant="large"` = large title under the nav row) |
| Errors / blocked | `ui/ErrorState` (+ `NetworkTag`) |
| Empty lists | `EmptyState` (glyph · title · one line · tinted action) |
| Network | `NetworkPicker` — fill chip + context menu, always confirms (`compact` = no chevron, for Home) |
| Accounts | `WalletSwitcher` — in Profile and as the Home account sheet. Edit shows the remove buttons; the phrase is named only when there is more than one |
| Popups | `popup/Popup`: `Dialog`, `Sheet`, `SignSheet`, `popup.confirm/sign/notice()` — never `Alert.alert` |
| Amounts | `flow/AmountEntry` (56pt amount, fill chips, keypad, button), `NumericKeypad` (60dp keys; 56 below 780dp tall, 52 below 700dp) |
| Progress | `flow/ProcessingOverlay` (steps in a grouped block), `brand/VerifyingPulse` — never a bare spinner |
| Brand moment | `brand/BrandMark`, `brand/BrandBackdrop` |

Icons: Ionicons. Tab bar: outline glyphs, filled when selected. In grouped
rows, icons sit in a rounded-square tile; quick actions are circles.

### Popups & sheets

Dialog: `cardBg`, 14dp corners, title3 question, subhead context, one button +
plain "Cancel". Sheets: grabber 36×5, 14dp top corners, close by swiping the grabber
or title down, or by the backdrop. A popup opened from inside a sheet is a
`Dialog` rendered in that sheet, not `popup.*` (iOS shows one modal per host).
**Signing is always a bottom sheet** (`SignSheet` / `popup.sign()`).

## 7. Patterns

- **Wallet home**: account (left, takes the free width, opens the Accounts
  sheet) · compact network chip · scan/bell → "Total balance" + 48pt amount + freshness + address pill →
  five tinted circular quick actions (Send solid gold) → segmented
  Assets/Activity/Cards → one grouped section.
- **Settings**: large title, Apple-ID-style account row, sections with
  gold-tinted icon tiles, destructive action alone in the last section.
- **Money screens**: asset chip (with `TokenIcon`) → big amount → Available/Max
  → chips → keypad → one button. **Review**: grouped `KeyValueRow`s → Confirm.
- **Send** (who → amount → review): the first screen picks *who* — address
  field with Paste, two tiles (Scan QR, Tap a card), Recent, Your accounts,
  card top-ups. The amount screen shows a "To …" pill (tap to change). A
  payment request with an amount skips straight to Review.
- **Receive**: one screen — name + network dot, QR, address, Copy/Share, then
  rows "Request an amount" and "Take a card payment". No tabs.
- **Charge** (`/tap`): token chip, amount, keypad, "Charge 12.50 USDC"; while
  waiting for the card the whole screen is the wait (amount, radar, countdown,
  Cancel). Sending by card is in Send, requesting by QR is in Receive.
- **Scan**: corner viewfinder, "Scan to pay", round Paste / Photos / Light.
- Figma reference: "Noir — Send, Receive, Tap & QR redesign" (2026-12-23).
- **History rows**: what happened (`txTitle`) · who with + when · signed amount.
- **Errors** (`ErrorState`): glyph · title · one sentence · one primary · plain
  secondary · "Technical details".
- **Status** is coloured text (or a coloured dot), not a boxed pill.

### Do / Don't

- Do use `ListSection` for anything list-shaped; don't draw boxes, borders or 1px dividers.
- Do keep gold for the primary button, selection and links; not for decoration, headings or borders.
- Do use `Type.*`; Jost comes only through `largeTitle`, `title*` and `display`, with no `fontWeight` on top.
- Do use translucent fills for controls inside sheets; `midGrey` on a sheet disappears.
- Don't add shadows/glows to cards; elevation comes from surface colour.

## 8. Motion

150–300ms, purposeful only. Buttons and quick actions spring to 0.94–0.97 on
press (`PressableScale pressedScale`); rows dim. Sheets slide, dialogs fade.
No entrance animations on content. Honour `useReducedMotion()` (no scale).

## 9. Touch-only payment rules

### 9.1 Interaction Rules

#### 9.1.1 The "Tap-and-Go" Principle
- **Zero Confirmation**: For transactions under a set threshold (e.g., ₱500), no user confirmation is required on the phone. The hardware tap *is* the confirmation.
- **Immediate Feedback**: Haptic feedback (long vibration) and a visual "Success" animation must occur within 500ms of a successful tap.
- **Always Ready**: The Merchant POS screen should default to a "Ready to Tap" state. The numeric keypad should be secondary or auto-triggered.

#### 9.1.2 NFC Persistence
- The app should maintain an active NFC session whenever it is in the foreground on the "Pay" or "POS" screens.
- Avoid "Scan" buttons. The user should just hold the device near the reader/tag.

### 9.2 Visual Specs (Noir Mood)

#### 9.2.1 The Gold Glow
- Use a radial gradient or shadow (`gold` with 0.5 opacity) around the `ReadyToTapIndicator`.
- When a device is detected, the glow should "pulse" or expand.

#### 9.2.2 Typography for Amounts
- Use `Type.display` (Jost, tabular) for transaction amounts — see §4.
- Primary Currency: **PHP (₱)**. Secondary (dimmed): **XLM**.

#### 9.2.3 Animations
- **Radar**: A continuous ripple effect centered on the cat logo when waiting for a tap.
- **Success**: A circular progress bar that completes and transforms into a `gold` checkmark.

### 9.3 Component Specs

#### 9.3.1 `ReadyToTapIndicator`
- **Idle**: Muted silver cat logo.
- **Searching**: Pulsing gold ring.
- **Success**: Solid gold logo + haptic pulse.

#### 9.3.2 `NumericKeypad`
- Integrated directly into the POS screen, not a modal.
- Large, tactile keys with `midGrey` background and `white` text.
- `gold` "Charge" button that only appears/activates after an amount > 0 is entered.

### 9.4 State Management
- `isNfcActive`: Global boolean in `useAppStore`.
- `lastTransaction`: Store the last successful tap for immediate display on the "Success" screen.
- `tapTimeout`: 30 seconds of inactivity on the Pay screen should trigger a "Still there?" prompt or return to Home.

### 9.5 Security Specs
- **Biometric Unlock**: Required only when the app is first opened or after 10 minutes of inactivity.
- **Daily Limit**: Each linked device has a hard limit managed via the Soroban contract. The app should fetch and display "Remaining Today" on the Home screen.

## 10. Status

2026-12-22: moved to the Apple HIG dark system (iOS colour semantics, system
type scale, inset-grouped lists, 50dp buttons, segmented controls, real coin
logos). The card screens' `CardUi` and the money flows' `popup/hig` +
`popup/Grouped` stand-ins were merged into `ui/List`, `ui/CardFace` and the
tokens. Card PIN removed — the phone's screen lock is the only PIN. History is
"See all activity"; the fourth tab is Browse (no wallet bridge).
