# @noirx402/agent-sdk

[![npm](https://img.shields.io/npm/v/@noirx402/agent-sdk)](https://www.npmjs.com/package/@noirx402/agent-sdk)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
![network: Stellar Testnet](https://img.shields.io/badge/network-Stellar%20Testnet-black)

Tap-to-pay on Stellar, from any app. Noir links an NFC card to a constrained
payment **agent**: the card's owner decides which key may spend, which asset,
how much per payment, and until when. This SDK lets your app read those
policies, check a payment before trying it, run the tap-to-pay
`authorize` → `claim` flow, manage the whole card lifecycle, and react to
every change through events or signed webhooks.

Everything lives in Noir's three Soroban contracts, so there's **no Noir
server and no API key**. It runs in Node, the browser and React Native, and it
never handles a user's secret key: writes go through the user's own wallet.

> **Testnet only.** The contracts are deployed to Stellar Testnet and have not
> had a third-party audit. Don't point this at real funds.

**Used by** the [Noir Android app](https://github.com/noirx402/noir/tree/main/frontend)
and the [Noir Chrome extension](https://github.com/noirx402/noir/tree/main/extension),
both of which encode their contract calls with this package.

## Contents

- [Install](#install)
- [How a Noir payment works](#how-a-noir-payment-works)
- [Quick start: accept a Noir tap in a dApp](#quick-start-accept-a-noir-tap-in-a-dapp)
- [Read a policy and check a payment](#read-a-policy-and-check-a-payment)
- [Pay and claim](#pay-and-claim)
- [The card lifecycle](#the-card-lifecycle)
- [Payment requests (another phone's card)](#payment-requests-another-phones-card) · [NTAG 424 tap proofs](#ntag-424-tap-proofs)
- [Events](#events) · [Webhooks](#webhooks) · [Networks](#networks)
- [React Native](#react-native) · [Troubleshooting](#troubleshooting) · [Develop](#develop)

## Install

```bash
npm install @noirx402/agent-sdk @stellar/stellar-sdk
```

`@stellar/stellar-sdk` (v16) is a peer dependency, so your app and the SDK share
one copy.

**Node:** `^22.23.4`, `^24.22.1` or `>=26.12.1`. These are the releases patched for
the Node2Shell advisory. npm only warns on other versions, but **yarn refuses to
install**. Run `node -v` first if `yarn add` fails with *"The engine "node" is
incompatible"*. Browsers and React Native are unaffected.

## How a Noir payment works

```
 card owner                         agent key                    merchant
 ──────────                         ─────────                    ────────
 registerDevice (tag → wallet)
 registerAgent  (cap, daily limit, asset, expiry)
 fundEscrow     (XLM into escrow)
                        ── card is tapped ──▶ authorizePayment ──▶ pending balance
                                                                   claim ──▶ XLM
 unlinkDevice   (escrow comes back)
```

- **Device hash:** the 64-character hex SHA-256 of the NFC tag's UID. It's the
  only thing the chain knows about the card.
- **Agent:** a Stellar key the owner delegates to. It can only spend from that
  device's escrow, and only within its policy.
- **Asset:** a Soroban token contract ID. On Testnet that's native XLM's Stellar
  Asset Contract (see below).
- **Amounts:** `bigint` in stroops (1 XLM = 10,000,000). Use `toStroops` and
  `fromStroops` instead of floats.

Getting the values the examples use:

```ts
import { Asset, Networks } from '@stellar/stellar-sdk'
import { NoirAgentClient } from '@noirx402/agent-sdk'

const noir = new NoirAgentClient()                        // Testnet by default
const asset = Asset.native().contractId(Networks.TESTNET) // XLM's token contract
const deviceHash = '…'                                    // from the tap (64 hex chars)
const agent = (await noir.getPolicy(deviceHash))?.agent   // the card's agent key
```

## Quick start: accept a Noir tap in a dApp

```ts
import { NoirAgentClient, noirExtensionSigner, walletSigner, toStroops, fromStroops } from '@noirx402/agent-sdk'

const noir = new NoirAgentClient()

// Who signs: the Noir extension…
const merchant = await noirExtensionSigner()
// …or any wallet from the Stellar Wallets Kit (Varial, xBull, Lobstr, …)
// const { address } = await StellarWalletsKit.getAddress()
// const merchant = walletSigner(StellarWalletsKit, address)

const check = await noir.checkPayment({ deviceHash, agent, asset, amount: toStroops('2.5') })
if (!check.ok) throw new Error(`Card refused: ${check.reason}`)

console.log(fromStroops(await noir.getPendingBalance(merchant.publicKey)), 'XLM to claim')
await noir.claim({ merchant, token: asset })
```

| Helper | Does |
|---|---|
| `noirExtensionSigner()` | connects to the Noir browser extension (one approval per site) and returns a signer |
| `noirExtension()` | the extension's `window.noir.stellar` provider, or `null` when it isn't installed |
| `walletSigner(wallet, address)` | wraps any SEP-43 wallet: the Stellar Wallets Kit, Varial's (Freighter's) API, `window.noir.stellar` |
| `keypairSigner(secret)` | a signer from a secret key, for servers and agents that hold their own key |
| `toStroops('1.5')` / `fromStroops(15000000n)` | exact conversion between XLM strings and stroops (7 decimals, no floats) |

## Read a policy and check a payment

```ts
const policy = await noir.getPolicy(deviceHash)
// { agent: 'G…', maxAmount: 50000000n, asset: 'C…', expiresAt: Date | null,
//   periodSecs: 86400, periodCap: 500000000n } or null (periodCap 0n = no daily limit)

const check = await noir.checkPayment({ deviceHash, agent, asset, amount: 10_000_000n })
// { ok: true } or { ok: false, reason: 'no_agent' | 'wrong_agent' | 'wrong_asset'
//   | 'invalid_amount' | 'over_limit' | 'over_period_cap' | 'expired' | 'insufficient_escrow' }
```

`checkPayment` asks the contract's own `check_payment`, so it can never
disagree with what `authorize` will enforce. Reads need no account and no signer.

| Method | Returns |
|---|---|
| `getPolicy(deviceHash)` | the agent policy, or `null` |
| `getDevice(deviceHash)` | `{ owner, agent, active, createdAt }`, or `null` |
| `isDeviceAuthorized(deviceHash, agent)` | `true` when `agent` is the device's linked agent and the device is active |
| `getDeviceOwner(deviceHash)` | owner wallet address, or `null` |
| `getDeviceAgent(deviceHash)` | agent recorded in `device_registry`, or `null` |
| `listDevices(wallet)` | device hashes registered to a wallet |
| `getEscrowBalance(deviceHash)` | escrowed amount (`bigint`, smallest unit) |
| `getEscrowToken(deviceHash)` | token the escrow is bound to, or `null` before the first fund |
| `getPendingBalance(merchant)` | what the merchant can claim |
| `getPeriodRemaining(deviceHash, agent)` | `{ remaining, resetsAt }` left in the current daily window; both `null` with no daily limit |
| `checkPayment({...})` | `{ ok }` or `{ ok: false, reason }` |

## Pay and claim

Writes take a **signer**: anything with `publicKey` and
`signTransaction(xdr, { networkPassphrase })`. That's the Varial (formerly Freighter) and
Stellar Wallets Kit shape, so a connected browser wallet works as-is and the
secret key never reaches this SDK.

```ts
import { keypairSigner } from '@noirx402/agent-sdk'

// The agent key spends from the device's escrow, within its policy.
const { hash } = await noir.authorizePayment({
  agent: keypairSigner(process.env.AGENT_SECRET!),
  deviceHash, merchant, asset, amount: 10_000_000n,
})

// The merchant collects everything pending.
await noir.claim({ merchant: walletKitSigner, token: asset })
```

Refusals throw `NoirContractError` with the contract's own error name:

```ts
import { NoirContractError } from '@noirx402/agent-sdk'

try {
  await noir.authorizePayment({ /* … */ })
} catch (e) {
  if (e instanceof NoirContractError && e.errorName === 'InsufficientBalance') askOwnerToTopUp()
  else throw e
}
```

| Contract | Errors |
|---|---|
| `deviceRegistry` | `DeviceNotFound`, `NotOwner`, `AlreadyRegistered` |
| `agentRegistry` | `AgentNotFound`, `AlreadyRegistered`, `InvalidPolicy`, `NotOwner` |
| `paymentEscrow` | `InsufficientBalance`, `AgentNotAuthorized`, `NotDeviceOwner`, `NothingToClaim`, `DuplicateAuth`, `AgentStillActive`, `DeviceNotRegistered`, `InvalidAsset`, `InvalidRecipient`, `InvalidAmount` |

## The card lifecycle

`execute(signer, op)` runs any Noir write. The signer is the acting account:
the agent for `authorize`, the merchant for `claim`, and the device owner for
everything else. In call order:

```ts
// 1. Link the tag to the wallet with its agent key.
await noir.execute(ownerWallet, { kind: 'registerDevice', deviceHash, agent })
// 2. Give the agent a constrained policy (maxAmount 0n = no cap, expiresAt null = never,
//    periodCap 0n = no daily limit). The contract refuses a per-payment cap above the daily one.
await noir.execute(ownerWallet, {
  kind: 'registerAgent', deviceHash, agent, asset,
  maxAmount: 50_000_000n, expiresAt: new Date('2027-01-01'),
  periodSecs: 86_400, periodCap: 500_000_000n, // at most 50 XLM a day
})
// 3. Fund the card, or take some back.
await noir.execute(ownerWallet, { kind: 'fundEscrow', deviceHash, token: asset, amount: 100_000_000n })
await noir.execute(ownerWallet, { kind: 'defundEscrow', deviceHash, token: asset, amount: 20_000_000n })
// 4. Stop the agent without unlinking the card.
await noir.execute(ownerWallet, { kind: 'revokeAgent', deviceHash })
```

An escrow is bound to the token it was first funded with. Any other token is
refused with `InvalidAsset`.

**Unlinking a card.** Never send `revokeDevice` while the escrow holds funds:
the escrow finds its owner through `device_registry`, so the funds would be
stranded. `unlinkDevice` runs the safe order (revoke the agent, then
`sweepOnRevoke` returns the whole escrow, then revoke the device). If a step
fails, call it again to continue from that step. A step that ends in
`PreparedMismatchError` stops there each time until its prepared transaction
matches, and the device stays registered. A balance the escrow records for another
wallet stays where it is, and `escrowReturned` is `0n`:

```ts
const { escrowReturned } = await noir.unlinkDevice({ owner: ownerWallet, deviceHash })
```

**Signing somewhere else** (a hardware key, another service, your own
transaction pipeline): split it in two.

```ts
const unsignedXdr = await noir.prepare(ownerAddress, op) // simulated, fees set
const hash = await noir.submit(signedXdr)                 // waits for confirmation
```

On the signing side, check the XDR against the operation first. This applies to
`prepare()`, to the REST gateway's `POST /v1/transactions/prepare`, and to any
outside signer:

```ts
import { checkPrepared, TESTNET } from '@noirx402/agent-sdk'

const { networkPassphrase, contracts } = TESTNET // your own settings, not the response's
const tx = checkPrepared(unsignedXdr, { source: ownerAddress, op, networkPassphrase, contracts })
// throws PreparedMismatchError when it differs; otherwise sign `tx` (or the same XDR)
```

- `op` is your own operation, in SDK types: amounts and `nonce` are `bigint`, and
  `expiresAt` is a `Date`.
- Send your own `nonce`. If you left it out, copy only that value (example below).
  Never pass the returned `operation` itself.
- Use your own network passphrase, here and when signing. The XDR doesn't name a network.
- The transaction must hold that one call and at most one authorization, by the
  source account and for the same call. `fundEscrow` may also contain its own
  transfer into the escrow. `execute` applies the same rule.
- `checkPrepared` also needs an expiry at most 15 minutes ahead of your clock, no
  other precondition (ledger bounds, minimum sequence, extra signers) and no memo.
  The SDK sets 5 minutes, so check and sign soon after preparing.
- **Not checked:** the fee and the sequence number. Look at `tx.fee` (in stroops)
  before signing.
- If a submit is reported as failed, look up the hash or wait for the expiry before
  signing again, and reuse the same `nonce`. When `submit` stops waiting after 60
  seconds, or its first send gets no answer, the error has that hash as `hash`.

```ts
// The gateway chose the nonce: write out your own operation and copy only that value.
const tx = checkPrepared(response.xdr, {
  source: agentAddress, networkPassphrase, contracts,
  op: {
    kind: 'authorize', deviceHash, merchant, asset, amount: 10_000_000n,
    nonce: BigInt(response.operation.nonce),
  },
})
```

Tokens whose `transfer` needs another approval from the signer are not supported
by `execute` or `prepare`. Use `toCall` to build such a transaction yourself.

Or just take the contract call and build the transaction yourself:

```ts
import { toCall } from '@noirx402/agent-sdk'

const { contract, method, args } = toCall(ownerAddress, op)
// contract: 'deviceRegistry' | 'agentRegistry' | 'paymentEscrow'
// method:   e.g. 'fund_escrow'; args: xdr.ScVal[] in the contract's order
```

## Payment requests (another phone's card)

When a card is tapped on a phone that doesn't hold its agent key, that phone
can't pay, and neither can any server. The merchant signs a **payment request**
and the card owner's phone, which holds the agent key, decides and pays through
`payment_escrow.authorize`, so the policy and the daily limit still apply on-chain.

```ts
import { createPaymentRequest, signPaymentRequest, verifyPaymentRequest, decidePaymentRequest } from '@noirx402/agent-sdk'

// Merchant phone
const signed = signPaymentRequest(createPaymentRequest({
  network: Networks.TESTNET, deviceHash, merchant: merchantPub, asset, amount: 30_000_000n, label: 'Kape',
}), merchantSecret)

// Owner phone
const v = verifyPaymentRequest(signed, { networkPassphrase: Networks.TESTNET, seenNonce: (n) => seenNonces.has(n) })
if (!v.ok) throw new Error(v.reason) // invalid | wrong_network | bad_signature | expired | not_yet_valid | too_long | replayed
const d = decidePaymentRequest({
  request: signed.request, agent: agentPub, policy: await noir.getPolicy(deviceHash),
  periodRemaining: (await noir.getPeriodRemaining(deviceHash, agentPub)).remaining,
  escrowBalance: await noir.getEscrowBalance(deviceHash),
  autoApproveCap: 50_000_000n, // 5 XLM pays without asking; 0n = always ask
  freshTap: sunVerified,       // only a fresh NTAG 424 proof may skip the owner
  knownPayee: approvedPayees.has(signed.request.merchant), // false = ask the owner
})
// { action: 'auto' } | { action: 'confirm' } | { action: 'refuse', reason }
```

`knownPayee` is optional; left out, the decision doesn't consider the payee. Pass
it so the owner is always asked about a payee they haven't approved. Keep that
list on their phone, and add a payee only after they confirm it.

The request covers network, card, merchant, asset, amount, label, a 128-bit
nonce and a 60-second lifetime; changing any of them breaks the signature.
The Noir relay (`sdk/noir-api`) only stores and forwards signed requests. It
holds no keys and moves no money. The owner's phone authenticates to it with
`relayAuthHeaders(secret, 'poll' | 'result', subject)`.

## NTAG 424 tap proofs

An NTAG 213's UID can be copied. An NTAG 424 DNA set up for SUN writes a fresh,
AES-signed proof into its URL on every tap. The keys stay on the owner's phone,
which checks the proof before paying:

```ts
import { parseSunUrl, verifySun } from '@noirx402/agent-sdk'

const sun = parseSunUrl(tappedUrl) // { picc, cmac } or null
const r = verifySun(sun!, { metaReadKey, fileReadKey }, { expectedUid, lastCounter })
// { ok: true, uid, counter } (store counter) or { ok: false, reason:
//   'malformed' | 'bad_picc' | 'bad_mac' | 'uid_mismatch' | 'replayed' }
```

## Events

| Type | Fields |
|---|---|
| `device.registered` / `agent.registered` | `deviceHash`, `agent` |
| `device.revoked` / `agent.revoked` | `deviceHash` |
| `escrow.funded` / `escrow.defunded` / `escrow.swept` | `deviceHash`, `amount`, `token` |
| `payment.authorized` | `deviceHash`, `merchant`, `amount`, `token` |
| `payment.claimed` | `merchant`, `amount`, `token` |
| `payment.paid` | `deviceHash`, `recipient`, `amount`, `token` |

Each also carries `id` (unique), `contractId`, `ledger`, `ledgerClosedAt` and `txHash`.

```ts
const stop = noir.watch({
  types: ['payment.authorized', 'payment.paid'],
  token: asset, // optional: only events in this token
  onEvent: (e) => {
    if (e.type !== 'payment.authorized' && e.type !== 'payment.paid') return
    const payee = e.type === 'payment.paid' ? e.recipient : e.merchant
    if (payee !== myMerchantAddress || e.token !== asset) return
    if (seenEvents.has(e.id)) return           // each event pays for one order
    const order = findOpenOrder(e.amount)      // the exact price, in the token's smallest unit
    if (!order) return
    seenEvents.add(e.id)
    markOrderPaid(order, e.txHash)
  },
})

const { sequence } = await noir.server.getLatestLedger()
const lastDay = await noir.pastEvents(sequence - 17_000) // RPC keeps about 7 days
```

**Before marking an order paid**, check the payee, the `token`, the exact `amount`
and that you haven't handled this `id` before. A card can hold any token its owner
chose, so an amount means nothing until you know which token it is in. Two open
orders at the same price can't be told apart by the amount, so give each its own
amount or payee address.

A payment arrives as `payment.authorized` (you collect it with `claim`) or as
`payment.paid` (it went straight to you; the Noir app pays this way), so listen for
both. `payment.paid` names the payee `recipient`, so the `merchant` filter doesn't
match it. Check the payee in your handler, as above.

## Webhooks

Run a relay that POSTs each event to your endpoint, signed with HMAC-SHA256:

```ts
import { startWebhookRelay } from '@noirx402/agent-sdk'

startWebhookRelay(noir, { url: 'https://your.app/noir-hook', secret, deviceHash })
```

Your endpoint receives `{ "event": { ... } }` (amounts as decimal strings) with
an `X-Noir-Signature: t=<unix>,v1=<hex>` header. Verify it against the **raw**
body before trusting anything:

```ts
import { verifyWebhookSignature } from '@noirx402/agent-sdk'

if (!(await verifyWebhookSignature(secret, rawBody, req.headers['x-noir-signature']))) return 401
```

The signature proves who sent the event, not that it pays your order: check the
payee, `token`, `amount` and `id` as in [Events](#events).

Deliveries older than 5 minutes are rejected (replay protection). Delivery is
at-least-once, with retries on network errors, 429 and 5xx, so dedupe on
`event.id`. Ready-to-run examples are in [`examples/`](https://github.com/noirx402/noir/tree/main/sdk/agent-sdk/examples):
`check-and-pay.ts`, `webhook-relay.ts` and `webhook-receiver.ts`.

Apps that can't run JavaScript, or want API keys and rate limits in front of
Noir, can use the REST gateway in [`sdk/noir-api`](https://github.com/noirx402/noir/tree/main/sdk/noir-api).

## Networks

The Testnet deployment is built in as `TESTNET`:

| Contract | Testnet ID |
|---|---|
| `device_registry` | `CBSEXG7OVANQGTA2GVJZBDZ7VTDNKVAN46UJZZT34IE655A24NAMAYEL` |
| `agent_registry` | `CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG` |
| `payment_escrow` | `CA2H2JZZSS3D4B74QZLF4K7AJZO5M42K22YBI66DPBOAYA62WHDHUY4R` |

A contract redeploy mints new IDs, and a new SDK version ships them (see the
[changelog](./CHANGELOG.md)). For your own deployment, or to pin IDs yourself:

```ts
new NoirAgentClient({
  network: { rpcUrl, networkPassphrase, contracts: { deviceRegistry, agentRegistry, paymentEscrow } },
})
new NoirAgentClient({ rpcUrl: 'https://your-rpc.example' }) // Testnet IDs, your own RPC
```

## React Native

The SDK itself has no Node-only code, but stellar-sdk v16 needs two fixes in
React Native (this is how the Noir app does it, in `frontend/src/services/stellar-service.ts`):

- **XDR encoding.** `TransactionBase.toXDR()` produces comma-separated bytes
  instead of base64 under Hermes. Wrap it in `Buffer.from(...).toString('base64')`.
- **HTTP.** Import stellar-sdk from `@stellar/stellar-sdk/axios` so requests go
  through XMLHttpRequest.

If you'd rather keep your own transport, use `toCall` for the encoding and
`parseContractError` for the errors, and submit with your existing code.
`startWebhookRelay` and `verifyWebhookSignature` need `crypto.subtle`, which
React Native doesn't have. They're meant for servers anyway.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `yarn add` fails: *engine "node" is incompatible* | Your Node is outside the supported range. See [Install](#install). |
| `deviceHash must be 32 bytes of hex` | Pass the SHA-256 of the tag UID as 64 hex characters, not the raw UID. |
| `NoirContractError … AgentNotAuthorized` | No agent, wrong agent key, over the cap, or expired. Call `checkPayment` first for the exact reason. |
| `NoirContractError … InvalidAsset` | The escrow is bound to a different token than the one you passed. Check `getEscrowToken`. |
| Reads return `null` for a card you just linked | You're on a different deployment. Compare `noir.contracts` with the IDs above. |

## Develop

```bash
npm test                      # unit tests
npm run test:testnet          # live reads, a refused claim and event paging on Testnet
npm run test:security-matrix  # every contract refusal, live on Testnet
npm run build
```

## License

[MIT](./LICENSE)
