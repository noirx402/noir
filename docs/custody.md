# Custody model

Noir is a **non-custodial** wallet. Every key that can move funds is created
and held by the user, or by an agent key the user's own wallet derives. Noir's
server never holds a user key, never signs a user payment, and never receives
user funds.

This page describes how the software is built. It is not legal advice.

## Where each key lives

| Key | Created by | Stored at | Can move |
|-----|------------|-----------|----------|
| Recovery phrase (BIP-39) | The app or extension, on the user's device | **App:** Android Keystore / iOS Keychain via `expo-secure-store` (`wallet_keys`). **Extension:** `chrome.storage.local`, AES-256-GCM under a key stretched from the user's password with PBKDF2-SHA256, 600k iterations (`extension/src/shared/vault.ts`). | Everything; every other key derives from it |
| Wallet key (`m/44'/148'/0'`) | Derived from the phrase on the device | Same as above | The wallet's balance |
| Agent key per card (`m/44'/148'/<n>'`, SEP-5) | Derived from the phrase on the device when a card is linked | App: Keystore / Keychain (`x402.agent.<n>.secret`) | Only that card's escrow, within its on-chain `AgentPolicy` (per-payment cap, daily limit, asset, expiry) |
| NFC card (NTAG213) | None: the card holds no key | — | Nothing. The app stores only the SHA-256 of its UID. |
| NTAG 424 DNA SUN keys (optional) | The owner, when setting up a 424 card | Owner's phone, secure storage (`x402.sun.<hash>`) | Nothing. They only prove a tap came from the real card; the check runs on the owner's phone |
| Contract admin | The deployer | The deployer's machine | Nothing (see below) |

The web build of the app is a UI preview only. On web, wallet and agent
secrets are held in memory for the session and never written to the browser's
`localStorage` (`frontend/src/services/secureStorage.ts`).

The recovery phrase can be exported by the user (Settings → Recovery phrase &
keys). The same phrase restores the wallet and every agent key in any
SEP-5 wallet.

## How a card pays

1. The owner links a card: `device_registry.register` and
   `agent_registry.register_agent`, both signed by the owner's wallet key.
2. The owner funds that card's escrow: `payment_escrow.fund_escrow`, signed by
   the owner.
3. On a tap, the card's **agent key** signs `payment_escrow.pay`. The
   contract checks the agent, the policy and an increasing nonce before it
   moves anything.
4. The money goes straight to the payee. Only a payment made with `authorize`
   needs a claim, signed with the merchant's own key: `payment_escrow.claim`.
5. Revoking returns the card's whole escrow to the owner:
   `payment_escrow.sweep_on_revoke`, signed by the owner.

A tap pays only when the card's agent key is on the phone doing the signing.
The app has no path that asks a server to sign for a card or to pay on a
card's UID.

### A card tapped on someone else's phone

1. The merchant's phone reads the card and signs a **payment request** with the
   merchant's own key: network, card hash, merchant, asset, amount, a random
   128-bit nonce, a 60-second expiry and, for an NTAG 424 card, the tap proof
   the card just produced. It sends the request to the relay.
2. The card owner's phone, the only place the card's agent key lives, picks the
   request up from the relay. It proves it may read the card's requests with a
   signature from the owner or agent key, never by sending a key.
3. The owner's phone checks the merchant's signature, the network, the expiry,
   that it never saw the nonce, the tap proof (424 cards), and the on-chain
   policy, daily limit and balance. The owner approves on the phone, with one
   exception. The phone pays without asking when all three are true:
   - the card is an NTAG 424 whose tap proof just verified as new;
   - the amount is at or under the card's auto-approve amount (default 5, in
     the card's token; the owner can change it or set it to always ask);
   - the owner has approved a payment to this payee address before.

   A plain NTAG213 card sends the same ID on every tap, so its ID alone never
   pays: every request for it needs the owner's yes. No answer before the
   request expires means no payment.
4. It pays with `payment_escrow.pay`, signed by the agent key, so the
   contract enforces the same policy and daily limit again, and tells the relay
   the transaction hash. The merchant can check the hash on-chain.

The relay is `sdk/noir-api` (`/v1/relay/*`). It stores signed requests in
memory for about a minute, and it can drop or delay one. It holds no merchant
key: every request is signed by the address it pays, and that signature covers
the network, card, payee, token, amount, nonce, times, shop name and tap
proof, so changing any of them breaks it. Any wallet can be a payee, and the
shop name is only what the payee typed. So when the owner's phone asks, it
shows the payee address and the amount, and it always asks about a payee the
owner hasn't approved before. The relay can't fake a payment either: the
merchant's phone looks the hash up on-chain.

### Freezing a card

Freeze revokes the card's agent on-chain (`agent_registry.revoke_agent`, signed
by the owner), so the next tap is refused by the contract; the card's balance
stays where it is. Unfreeze registers the policy again, with the same card key.
The app also sends a notification for every `payment_escrow` `authorize` from
the owner's cards.

If someone may have copied the card's key, don't unfreeze it: unlink the card
and link it again, which gives it a new key. After a lost phone, link your
cards under a wallet with a new recovery phrase.

## Noir's hosted gateway

The app's server features (relay, notifications, Gaian bridge) run on one
small container, `sdk/noir-api`, deployed from the private `noir-backend`
repo. It holds exactly one credential: Noir's own Gaian API key, kept in AWS
Secrets Manager. It holds no user key and has no Stellar signing key at all.
Leaving `EXPO_PUBLIC_RELAY_URL` empty turns every server feature off; the
wallet keeps working against Stellar directly.

## What Noir's server may do

- Relay messages between the user's devices, such as push notifications or a
  payment request a merchant sends to the owner's phone. It forwards requests
  and never holds a key.
- Index public Stellar data to show history and balances.
- Pay network fees for a transaction the user already signed (fee bump). It
  wraps the user's signed transaction and cannot change it.

## What Noir's server may never do

- Create, store, receive or recover a user's recovery phrase, wallet key or
  agent key, in any form, encrypted or not.
- Sign a payment, an `authorize`, or any transaction that moves user funds.
- Hold user funds, or pay on a card's UID alone.
- Exchange pesos and crypto, or run a swap, for users. Any peso on- or
  off-ramp is a link out to a licensed partner's own app.

`frontend/tests/20-non-custodial.test.ts` fails if the app calls a server
endpoint that holds or signs with a card's key, or references the removed
in-app exchange.

## Paying a QR code through Gaian (bridge built, off in the app)

Gaian is a payment partner that pays a QR Ph code in pesos and is paid in
USDC or XLM on Stellar. The gateway's `/v1/gaian/*` routes, signed by the
user's own wallet key, ask Gaian for a quote and an order. Gaian returns an
unsigned payment to its deposit address; the user's phone checks and signs
it and sends it to Stellar itself. Noir never holds the funds or signs, and
identity checks run on Gaian's own hosted page (Didit).

Noir is still Gaian's API client for these orders: they run under Noir's
Gaian account. That differs from the rule above that a peso ramp is a link
out to a licensed partner's own app. **The app does not show this flow yet.**
It stays off until a lawyer confirms, for the SEC and BSP, that Noir's role
here is not a regulated one (VASP, EMI or payment-system operator) and that
Gaian holds the Philippine licence for the conversion and payout. If that
review says no, the bridge is removed and Gaian is offered as a link out.

## Contract admins

Each contract's `initialize` stores an admin address only to stop the
contract from being initialised twice. No function reads it after that. The
admin cannot withdraw, sweep, freeze, pause or move escrow, and the contracts
have no upgrade function: a redeploy creates new contracts with new IDs and
leaves the old ones and their balances untouched.

If an upgrade path is ever added, it will be announced in `CHANGELOG.md` and
the release notes before it is deployed, with the new admin powers listed on
this page.

## Done for the non-custodial review (2026-12-21)

- Paying from a card linked on another phone: merchant-signed request with a
  nonce and expiry; the owner's phone signs, and asks first except in the one
  case [above](#a-card-tapped-on-someone-elses-phone).
- A daily spending limit in `AgentPolicy`, enforced by `payment_escrow`
  (needs the contract redeploy to be live).
- Freezing a card in one tap, a notification for every payment, and the cap,
  daily limit and expiry shown per card.
- NTAG 424 DNA tap proofs checked on the owner's phone. Only a card with a
  verified, fresh proof can pay without the owner's approval; a card ID alone
  never pays (`decidePaymentRequest` needs `freshTap`).
- Legacy server calls removed from the app: no login, server balances,
  server-submitted payments, merchant fiat settings or app-embedded API key.
  The old Cloud Run backend URL is gone from the app.
- The gateway rate-limits by the real client address behind its load
  balancer, sends no internal error details, and holds no user key.

## Still planned before mainnet

- Background delivery of approval requests by push instead of polling, so a
  tap above the auto-approve amount can be approved with the app closed.
