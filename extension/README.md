# Noir — browser extension

A Chrome (Manifest V3) Stellar wallet that lets any dApp connect to Noir and
ask for signatures, through a [SEP-43](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0043.md)
provider at `window.noir.stellar`. It ships with a
[Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit) module
(`kit-module/`) so dApps using the kit get Noir in their wallet list.

**Install:** [Noir on the Chrome Web Store](https://chromewebstore.google.com/detail/noir/gikfhchijjljpbhokmdmaadgmpbchmjl)

- **Same wallet as the app.** Import the Noir app's 12-word phrase: SEP-5
  derivation (`m/44'/148'/0'`) gives the same address.
- **Encrypted at rest.** The phrase is sealed with AES-256-GCM under a
  PBKDF2-SHA256 (600k) key from your password. The unlocked key lives only in
  `chrome.storage.session` and auto-locks after 15 minutes. After five wrong
  passwords (unlock, reveal phrase, export key or change password) each
  further try waits longer, doubling from 30 seconds up to an hour.
- **Every request is approved.** Connecting and each signature open a Noir
  window that shows the site, the network and what is being signed
  (payments, swaps and path payments, offers, contract calls with arguments,
  auth entries, messages) and when the transaction expires, with warnings for
  risky operations, a fee above 1 XLM, or a transaction that never expires.
  A site can have only one request waiting at a time, so a page can't flood
  you with approval windows.
- **Network-safe.** Requests for another network are refused; auth entries
  for another network are refused before signing.
- **Everything the app does with money.** Send XLM (with memo, reserve check,
  and opening new accounts), receive with a SEP-7 QR and payment link,
  Activity with sent/received filters and transaction details, and a receipt
  after every payment. Scan a payment QR with the camera, from the tab you're
  on, or from an image.
- **Tap to pay, on `payment_escrow`.** The Pay tab is the app's POS:
  *Charge* one of your cards (its agent signs `pay`, straight from the card's
  tap balance to you), *Pay by card* to a merchant's address
  (they claim it in their wallet), *Send to card* (tap someone's card, pay its
  owner), or show a *QR* request that watches your account and shows the
  payment when it lands. Card payments waiting for you show up with a Claim
  button. Before anything is signed, Noir checks the tap against the
  contract's own `check_payment`, the escrow balance and the agent's fee
  balance against the fee simulated for that exact payment (Testnet fees move a
  lot: 21 to 88 XLM per payment on 2026-12-22), and says which one is short. You pick USDC or
  XLM before the tap; a card that pays in the other token is refused and
  nothing is charged.
- **Noir cards, linked from the browser.** Link an NTAG213 card (scan it with
  Web NFC where the browser has a reader, or type its UID: it is hashed
  exactly as the app does, `sha256(UID)`), choose its token and limits, add to
  and withdraw from its tap balance, rename it, and unlink it without stranding
  funds (revoke agent → sweep escrow → sweep agent wallet → revoke device).
  Cards hold USDC by default (100 per payment, 500 a day) or XLM (250 and
  1,000), the same as the app, and every amount shows its token.
- **Agents.** Each card's agent is derived from your phrase at
  `m/44'/148'/0'/n'`, the same keys the app uses, so cards linked on either
  side work on both. See its limits and edit them, and add
  XLM to its account, which only pays network fees.
- **Popup, side panel or full tab.** The toolbar popup is a fixed 360×600.
  *Open in side panel* keeps Noir in Chrome's side panel next to the page
  you're on, so it stays open while you use a Stellar app. *Expand view* opens
  Noir in a tab on the same section. Outside the popup the layout fills the
  space: one centered column on narrow screens and a sidebar for the sections
  on desktop widths. Approval and scanner windows fill their window too.
- **Same look as the app.** The styles follow the mobile app's design system
  (`frontend/DESIGN.md`): network chip, centred balance, round action
  buttons, flat lists with outline icons, filled controls, and gold only for
  the brand and the one primary action.
- **Settings like the app.** Auto-lock time, change password, show the
  recovery phrase, export the secret key, connected sites, a directory of
  Stellar apps, and opt-in notifications for incoming payments (Chrome asks for
  the permission only when you turn them on).

## NFC in the browser

Desktop Chrome has no NFC API, so the card reader screen listens on every way
a browser can get a card's UID, at once:

| Source | Where | How |
|---|---|---|
| Web NFC (`NDEFReader`) | Chrome on Android | Hold the card to the phone |
| USB NFC reader in keyboard mode | Any desktop | Touch the card to the reader; it types the UID and Enter. Noir tells a reader from a person by typing speed |
| Typed UID | Anywhere | Read it with any NFC app, type it in |

Readers differ in what they type: pick *Hex*, *Decimal* or *Decimal,
reversed* in Settings → Card reader, and use *Test the reader* to check the
UID and device hash match the phone's. PC/SC readers such as the ACR122U don't
work: Chrome blocks the smart-card USB class from WebUSB.

## Build and load

```bash
npm ci
npm run build          # → dist/
```

Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `dist/`.
`npm run zip` produces `noir-wallet-extension.zip` for the Chrome Web Store.

## For dApps

```js
const noir = window.noir?.stellar          // present once the extension is installed
const { address, error } = await noir.requestAccess()
const { signedTxXdr } = await noir.signTransaction(xdr, { networkPassphrase })
const { signedAuthEntry } = await noir.signAuthEntry(preimageXdr, { networkPassphrase })
const { signedMessage } = await noir.signMessage('Sign in to example.com')   // SEP-53
const { network, networkPassphrase } = await noir.getNetwork()
```

Methods never reject; they resolve with the SEP-43 result or `{ error: { code, message } }`.
Codes: `-1` internal / not connected / locked, `-2` invalid input, `-3` wrong
network or unsupported, `-4` the user rejected. Also: `isConnected()`,
`isAllowed()`, `getAddress()` (no prompt once the site is connected), and a
`noir#initialized` window event.

With the Stellar Wallets Kit, use `NoirModule` (see `kit-module/README.md`).

## Tests

```bash
npm test               # unit: SEP-5 + agent vectors, vault, password throttling, signing,
                       # transaction descriptions, UIDs, SEP-7, activity
npm run test:testnet   # live Testnet: link → fund → withdraw → top up → policy → pay → unlink,
                       # and tap to pay: charge, pay a merchant by card, merchant claims; XLM and USDC cards
npm run test:e2e       # builds, loads dist/ in Chromium and drives onboarding, connect, every
                       # signing method, the kit module, the card reader (keyboard-mode reader
                       # and decimal format), the Pay tab, QR requests and QR scanning
npm run typecheck
```

## Layout

| Path | What |
|---|---|
| `src/background.ts` | Service worker: vault, auto-lock, site permissions, approval queue, signing |
| `src/inpage.ts` | `window.noir.stellar` provider (page world) |
| `src/content.ts` | Relay between the page and the service worker |
| `src/popup/` | Onboarding (with phrase check), Wallet, Send, Receive, Pay, Cards, Agents, Activity, Settings |
| `src/popup/reader.ts` | Card reader screen: Web NFC, USB keyboard-mode readers, typed UIDs |
| `src/popup/qrscan.ts` | QR scanning: camera (in a Noir window), current tab, image |
| `src/shared/tokens.ts` | Which token a card spends, default limits, amounts with their token |
| `src/shared/noir.ts` | Card, agent, escrow and payment logic the service worker runs |
| `src/approve/` | Approval window |
| `src/shared/` | SEP-5 derivation, vault crypto, password throttling (`guard.ts`), signing, transaction descriptions |
| `kit-module/` | Stellar Wallets Kit module, its Deno test and a ready-to-apply patch |

Not in this version: multiple wallets, charging someone else's card (its
agent key is on their device, so their phone has to sign; planned before
mainnet), fiat cash-out, hardware keys, and Firefox. The Noir contracts run on
Testnet; payments and dApp signing work on Mainnet too, but cards, agents and
tap to pay are Testnet-only.
