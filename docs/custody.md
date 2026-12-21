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
| Agent key per card (`m/44'/148'/<n>'`, SEP-5) | Derived from the phrase on the device when a card is linked | App: Keystore / Keychain (`x402.agent.<n>.secret`) | Only that card's escrow, within its on-chain `AgentPolicy` (per-payment cap, asset, expiry) |
| NFC card (NTAG213) | None: the card holds no key | — | Nothing. The app stores only the SHA-256 of its UID. |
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
3. On a tap, the card's **agent key** signs `payment_escrow.authorize`. The
   contract checks the agent, the policy and an increasing nonce before it
   moves anything.
4. The merchant claims with their own key: `payment_escrow.claim`.
5. Revoking returns the card's whole escrow to the owner:
   `payment_escrow.sweep_on_revoke`, signed by the owner.

A tap pays only when the card's agent key is on the phone doing the signing.
The app has no path that asks a server to sign for a card or to pay on a
card's UID.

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

## Contract admins

Each contract's `initialize` stores an admin address only to stop the
contract from being initialised twice. No function reads it after that. The
admin cannot withdraw, sweep, freeze, pause or move escrow, and the contracts
have no upgrade function: a redeploy creates new contracts with new IDs and
leaves the old ones and their balances untouched.

If an upgrade path is ever added, it will be announced in `CHANGELOG.md` and
the release notes before it is deployed, with the new admin powers listed on
this page.

## Planned before mainnet

Tracked as GitHub issues:

- Paying from a card linked on another phone: the merchant sends an unsigned,
  merchant-signed request with a nonce and expiry, and the owner's phone signs
  (owner confirmation above an auto-approve amount).
- A per-day spending limit in `AgentPolicy`.
- Freezing a card in one tap, and a notification for every payment.
