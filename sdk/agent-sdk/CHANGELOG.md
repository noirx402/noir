# Changelog

## 0.6.0

Same contracts as 0.5.0. Nothing was removed and no call changed its arguments. Some input is
checked more strictly, as listed below.

**Prepared transactions.**
- `checkPrepared(xdr, { source, op, networkPassphrase, contracts })` checks a prepared transaction
  against your own operation before you sign it somewhere else, and returns it. It must hold that
  one contract call and at most one authorization, expire at most 15 minutes ahead, and have no
  other precondition and no memo. The fee and the sequence number are not checked.
- New error `PreparedMismatchError`: the prepared transaction is not the requested operation.
- `execute()` applies the same call and authorization rule before it asks the signer, and
  `prepare()` checks the source account's authorizations. Both throw `PreparedMismatchError`.
  Tokens whose `transfer` needs another approval from the signer are not supported by either; build
  those transactions with `toCall`.

**Submitting.**
- `submit()` retries a failed status read until its 60-second deadline instead of throwing at once.
- When the network answers `TRY_AGAIN_LATER`, `submit()` sends the same signed transaction again,
  up to 20 seconds before that deadline.
- The error at the deadline, and the error of a first send that gets no answer, have a `hash`
  property. The messages are the same. Look that hash up before you sign again.

**Unlinking a card.**
- `unlinkDevice()` leaves a balance that the escrow records for another wallet where it is, finishes
  the unlink and returns `escrowReturned: 0n`.

**Events and webhooks.**
- Events arrive again from Stellar RPC v30, which no longer sends `inSuccessfulContractCall`. With
  SDK 0.5.0 and earlier, `getEvents()`, `pastEvents()`, `watch()` and webhooks return nothing there.
- **When you update:** missed events are not sent again. Reading from an older ledger or cursor
  returns them (RPC keeps about 7 days). Their `id`s are new to you, so checking the `id` is not
  enough: skip orders you already settled by hand, and don't match a payment to an order created
  after the payment's `ledgerClosedAt`.
- `watch()` and `startWebhookRelay()` take an optional `token` filter, off by default.
- The README and the webhook receiver example check the payee, the token, the exact amount and the
  event id before they mark an order paid, and handle `payment.paid` too.

**Payment requests and tap proofs.**
- `decidePaymentRequest` takes an optional `knownPayee`. When it is `false`, the answer is to ask the
  owner. Left out, the decision is the same as before.
- `verifyPaymentRequest` answers `invalid` unless `nonce`, `deviceHash`, `sun.picc` and `sun.cmac` are
  strings, when `amount` is a list or an object, and when `sun` is `null`. A plain number as `amount`
  still works, and `sun` can still be left out.
- `verifySun` answers `replayed` when `lastCounter` is given but isn't a number, for example `NaN`.
  For a card's first tap, leave `lastCounter` out.

## 0.5.0

Targets the contracts redeployed to Testnet on 2026-12-29 (`device_registry` `CBSE…AYEL`,
`agent_registry` `CDBJ…PAHG`, `payment_escrow` `CA2H…UY4R`; full IDs in `networks.ts`).
Not breaking: every 0.4.0 call works the same on the new contracts.

**Tag hardware profiles (Sprint 2 week 3).**
- New operations `registerDeviceWithProfile` and `setTagProfile`, and
  `NoirAgentClient.getTagProfile()`; types `NoirTagProfile`, `NoirTagModel`, helpers
  `tagProfileScVal`, `parseTagProfile`, `TAG_MODELS`.
- New event `device.profile`; contract error `InvalidProfile` (device_registry #5).

**NTAG 424 DNA keys.**
- `diversifyKey` (NXP AN10922 AES-128) and `deriveCardKeys(master, uid)`: per-card app
  master, SDM Meta Read and SDM File Read keys from one master key.
- `makeSunMessage(keys, uid, counter)`: the SUN message a card would write, for tests and
  simulators (the inverse of `verifySun`).

**Fixes.**
- Fix: `getEvents()` and `watch()` with no `startLedger` or cursor failed on Testnet with
  `XDR Read Error: unknown StellarValueType member for value 3`. The current ledger now comes from
  `getHealth` instead of `getLatestLedger`, which decodes the full ledger header. Apps should still run
  `@stellar/stellar-sdk` 16.4.1 or later, since 16.3.x and earlier cannot decode the new header value.

## 0.4.0

Targets the hardened contracts redeployed to Testnet on 2026-12-22 (`device_registry` `CBL6…NWQH`,
`agent_registry` `CAVZ…EBOQ`, `payment_escrow` `CDGW…RH5S`; full IDs in `networks.ts`).
**Breaking:** `register_agent` takes two more arguments and `sweep_on_revoke` one fewer, so 0.3.0
cannot register agents or sweep on the new contracts and 0.4.0 cannot on the old ones.

**Direct payments.**
- New operation `{ kind: 'pay', deviceHash, recipient, asset, amount, nonce }` and
  `NoirAgentClient.pay()`: `payment_escrow.pay` runs the same checks as `authorize` and pays the
  recipient straight away, with nothing left to claim.
- `decodeEvent` maps the escrow's `pay` topic to `payment.paid { deviceHash, recipient, amount }`.

**Hardened escrow.**
- `sweepOnRevoke(token, deviceHash)` no longer takes an agent; `unlinkDevice` no longer looks one up.
  Funds go back to the escrow owner recorded at funding.
- `getPendingBalance(merchant, token)` and new `getPendingCount(merchant, token)`. `claim` repeats
  while payments are left, because the contract pays at most 25 per call.
- `decodeEvent` reads both the old bare-amount event data and the new map, and surfaces `token`
  and `owner`.
- Error names `Overflow` (13) and `NonceTooFar` (14); `NotDeviceOwner` (4) now also covers anyone
  but the escrow owner funding or spending while it holds a balance.
- Amount strings over 64 characters are refused before parsing.

**Daily limit (issue D).**
- `registerAgent` takes optional `periodSecs` and `periodCap`: the most the agent can pay in each
  fixed window (for example 86 400 s). `payment_escrow.authorize` enforces it and refuses with
  `PeriodCapExceeded` (error 12).
- `NoirAgentPolicy` gains `periodSecs` and `periodCap`. `parsePolicy(raw)` reads either shape.
- `getPeriodRemaining(deviceHash, agent)` returns `{ remaining, resetsAt }`, both `null` with no cap.
- `checkPayment` refuses `over_period_cap` before anything is signed.

**Payment requests (issues C, E, F, G).**
- `createPaymentRequest`, `signPaymentRequest`, `verifyPaymentRequest`: a payment request signed by
  the merchant's Stellar key, bound to one network, card, merchant, asset and amount, with a random
  nonce and a 60-second lifetime. Tampering, wrong network, expiry and replay are all refused.
- `decidePaymentRequest(request, policy, opts)`: `auto` under the owner's auto-approve amount,
  `confirm` above it, `refuse` for anything the contract would refuse.
- `relayAuthHeaders` / `relayAuthBytes` / `verifyStellarSignature`: how the owner's phone proves to
  the relay that it may read a card's requests (a signature, never a key).
- `nextAuthorizeNonce()` for `payment_escrow.authorize`.

**NTAG 424 DNA tap proofs.**
- `parseSunUrl(url)` and `verifySun(sun, keys, opts)` check a Secure Unique NFC message (AN12196):
  the card's AES keys stay on the owner's phone, and a copied or replayed tap is refused.
- New dependency: `@noble/ciphers`.

## 0.3.1 (unreleased changes folded into 0.4.0)

Completes `device_registry` coverage (every public function except the admin-only `initialize`).

- `getDevice(deviceHash)` returns `{ owner, agent, active, createdAt }` (or `null`) from `get_device`.
- `isDeviceAuthorized(deviceHash, agent)` wraps `is_authorized`: linked agent and device active.
- `parseDeviceInfo(scVal)` and the `NoirDeviceInfo` type are exported for apps that read `get_device` themselves.

## 0.3.0

Targets the Week 4 contracts redeployed to Testnet on 2026-10-24. **Upgrade from 0.2.0:**
0.2.0 points `TESTNET` at the retired pre-fix contracts.

- `TESTNET` contract IDs updated to the 2026-10-24 deployment (`device_registry` `CAC4…QHU5`,
  `agent_registry` `CCMZ…EBV`, `payment_escrow` `CC7E…BFS`).
- Contract errors named for the Week 4 fixes: `NotOwner` (agent_registry), `DeviceNotRegistered`,
  `InvalidAsset`, `InvalidRecipient`, `InvalidAmount` (payment_escrow).
- New operations `registerDevice`, `revokeDevice` and `sweepOnRevoke`, so the whole card lifecycle runs
  through `execute`.
- `unlinkDevice({ owner, deviceHash })` removes a device in the only order that never strands escrow.
- `getEscrowToken(deviceHash)` and `getDeviceAgent(deviceHash)` reads.
- Node 22.23.4+ / 24.22.1+ (was documented as 20+).

## 0.2.0

First release on npm as `@noirx402/agent-sdk`.

- `noirExtensionSigner()` connects to the Noir browser extension; `walletSigner(wallet, address)` wraps any SEP-43 wallet (Stellar Wallets Kit, Freighter, `window.noir.stellar`).
- `toStroops` / `fromStroops`: exact 7-decimal amount conversion, no floats.
- `execute(signer, op)` runs every Noir write (`authorize`, `claim`, `registerAgent`, `revokeAgent`, `fundEscrow`, `defundEscrow`); `prepare` / `submit` split signing out.
- `listDevices(wallet)` reads a wallet's registered device hashes.
- Runs in Node 20+, browsers and React Native (no `Buffer`).
- `@stellar/stellar-sdk` is a peer dependency, so your app and the SDK share one copy.

## 0.1.0

- `NoirAgentClient`: read policies, device owners, escrow and pending balances; `checkPayment` through the contract's own `check_payment`.
- `authorizePayment` / `claim` for the tap-to-pay flow, with typed `NoirContractError`s.
- Typed contract events, `watch` / `pastEvents`, and an HMAC-signed webhook relay with `verifyWebhookSignature`.
