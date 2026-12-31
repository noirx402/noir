# Threat model and on-chain monitoring

Scope: the three Soroban contracts on Stellar Testnet, the React Native wallet, the Chrome
extension, and the payment relay / Gaian gateway (`sdk/noir-api`). Written in the STRIDE style
used by the [Stellar security docs](https://developers.stellar.org/docs/build/security-docs/).
Current deployment: [`deploy-evidence/deploy-testnet-20261222T070907Z.md`](../deploy-evidence/deploy-testnet-20261222T070907Z.md).

The contracts have not had a third-party audit. Their defences are the checks below, the 88
contract tests (`cargo test` in `backend/`) and the live security matrix
(`sdk/agent-sdk/tests/security-matrix.testnet.test.ts`).

## What we protect

| Asset | Where it lives | Who can move it |
|-------|----------------|-----------------|
| Main wallet key | Owner's phone: iOS Keychain / Android Keystore, protected by the phone's secure storage. The wallet password is a check inside the app; it doesn't encrypt the key | The owner only |
| Card agent key | Owner's phone, secure storage, one per card | The owner's phone, within the card's on-chain policy |
| Tap balance (escrow) | `payment_escrow`, per card, one token (USDC or XLM) | The card's agent within the policy (`authorize` / `pay`); the owner (`defund_escrow`, `sweep_on_revoke`) |
| Card policy | `agent_registry` | The device's owner only |
| Pending merchant payments | `payment_escrow` | The merchant (`claim`) |

Noir's servers hold no keys and no funds (see [custody.md](custody.md)). The NFC card holds no key
and no money: an NTAG213/215/216 only identifies the card, and an NTAG 424 DNA adds a per-tap proof (SUN).

## Who might attack

| Attacker | Has | Wants |
|----------|-----|-------|
| Card finder / pickpocket | The physical card | Spend its tap balance |
| Card cloner | A copy of a plain card's ID (read once, from a few cm) | Ask for payments again |
| Rogue requester | A Noir wallet and the relay URL; anyone can be a "merchant" | Get the owner to approve, or get auto-approved |
| Phone thief | The owner's phone, possibly unlocked | Keys, tap balances, main wallet |
| Malicious payee or payment partner | Control of a QR code or of an unsigned transaction (Gaian order) | Make the wallet sign more, or something else, than the user agreed to |
| Malicious website | A tab open next to the Chrome extension | Read the wallet or get a signature |
| Relay operator (or someone who took it over) | Request metadata, the ability to drop or forge relay messages | Learn spending patterns, block payments, trick the owner |
| Network attacker | Position between the phone and RPC / Horizon / relay | Change what the user sees or signs |

## Data flow

```mermaid
flowchart LR
  Card[NFC card: ID only, or NTAG 424 SUN] -->|tap| PayeePhone[Payee's phone: merchant screen]
  PayeePhone -->|signed request| Relay[(Relay: sdk/noir-api)]
  Relay -->|poll, signed by card agent| OwnerPhone[Owner's phone: keys in Keychain or Keystore]
  OwnerPhone -->|pay or authorize, signed by agent| Soroban[(Soroban contracts)]
  OwnerPhone -->|result| Relay
  Soroban -->|USDC or XLM| PayeeWallet[Payee wallet]
  OwnerPhone -->|QR Ph order, signature-authenticated| Gaian[(Gaian via gateway)]
  Gaian -->|unsigned XDR| OwnerPhone
  OwnerPhone -->|checked, signed payment| Horizon[(Horizon and DEX)]
```

Keys never cross an arrow: every signature is made on the owner's phone (or in the extension).

## Trust boundaries

1. **Card ↔ phone (NFC).** The card's ID is public and can be copied. It is never enough to pay.
2. **Requester ↔ relay ↔ owner's phone.** A payment request is signed by the requester's wallet
   key. The relay only passes requests on, and it accepts results only from the card's agent key.
3. **Phone ↔ Stellar RPC/Horizon.** Transactions are signed on the device and simulated before submission.
4. **Contracts ↔ contracts.** `payment_escrow` trusts only the `agent_registry` and `device_registry`
   IDs set at `initialize`.

## Threats (STRIDE)

| # | Threat | Example | Mitigation | Evidence |
|---|--------|---------|------------|----------|
| S1 | Spoofing a card | Someone copies an NTAG213's ID and asks for payment again | The owner's phone asks for every payment from a plain card. Auto-approve only applies to a fresh NTAG 424 SUN proof (counter must increase) **and** a payee the owner approved before | `frontend/tests/22-payment-relay.test.ts` |
| S2 | Spoofing a merchant | A requester types "Coffee Shop" as its name | There is no merchant registry. The approval sheet shows the payee address and says the name is unverified; a new payee always asks | same |
| S3 | Spoofing the agent | A stranger signs `authorize`/`pay` for someone's card | `agent.require_auth()` plus `check_payment` (agent must match the policy) | Matrix N2, N14c |
| T1 | Tampering with the amount or asset | Over the cap, or paid in another token | Per-payment cap, daily cap, policy asset and escrow token, all checked on-chain | N3, N4, N13, N14a |
| T2 | Policy hijack | A stranger revokes or replaces a card's agent | `register_agent` / `revoke_agent` need the device owner's auth | N7a, N7b |
| T3 | Stale policy after a card changes hands | A previous owner's policy spends the new owner's escrow | `authorize`/`pay` require the policy's owner to equal the device's current owner | `test_agent_hijack_rejected` |
| R1 | Repudiation | The owner disputes a payment | Every payment is an on-chain transaction with `authorize`/`pay` events; the app keeps the tx hash on the receipt | events table in [contracts.md](contracts.md) |
| I1 | Information disclosure | The card ID links taps to a person | The chain stores only the SHA-256 of the card ID. The relay sees device hashes and payee addresses, never keys | [custody.md](custody.md) |
| D1 | Relay down | Card payments on another phone can't reach the owner | Fails closed: no relay answer means no payment. The owner's own phone and the QR/Send flows don't use the relay | `waitForPayment` expiry |
| D2 | Spam requests | Flooding the owner with approval prompts, or holding a card's pending slots (its hash is readable from the card) | Requests must be signed; only signed fields are stored (2 KB body cap); at most 3 open requests per merchant key per card and 20 per card; per-client limits key IPv6 by /64 plus a gateway-wide limit per route group; 60 s expiry; replayed nonces dropped | `sdk/noir-api/tests/security.test.ts` |
| D3 | Gateway resource exhaustion | Free keypairs or rotating addresses filling in-memory maps, or creating Gaian users | Every map is bounded (LRU or refuse-when-full); Gaian account and KYC-link calls are limited per wallet and new Gaian users per hour | same |
| R2 | A forged "paid" result | The payer's phone reports an unrelated successful transaction hash to the merchant | The POS decodes the transaction and accepts it only if it is one successful escrow `pay`/`authorize` for this card, merchant, token and amount, not older than the request; the relay refuses a hash already used for another request | `frontend/tests/32-tap-payment-check.test.ts` |
| R3 | Replayed signed calls | A logged `X-Noir-Signature` reused within its 60 s window | Seen-signature cache (120 s) on Gaian and relay poll/result routes. The result signature does not yet cover the body (planned v2 subject); proxies must not log the header | `sdk/noir-api` tests |
| I2 | Webhook SSRF | A webhook URL whose host resolves to a private or metadata address | The host is resolved on each delivery, every address must be public, the connection goes to the checked address, redirects are not followed | `sdk/noir-api/tests/security.test.ts` |
| E1 | Replay | The same `authorize`/`pay` is submitted twice | Strictly increasing nonce per (device, agent), shared by `authorize` and `pay` | N6, N14b |
| E2 | Stolen phone | A thief with the owner's unlocked phone | The app opens with the wallet password or with phone unlock (on by default, can be turned off in Security). With the same recovery phrase in the browser extension, the owner can freeze or unlink the cards on the wallet's first account; for a lost phone, unlink them. Then move to a wallet with a new recovery phrase. The most a card can lose is its tap balance within its limits | [custody.md](custody.md#freezing-a-card) |
| E3 | Stranded or captured funds | A card is revoked while its escrow holds money, then its (public) hash is registered again by someone else | The escrow records its owner when funded (`escrow_owner`). Only that owner can defund or sweep it, also after a revoke; pay, authorize and top-ups refuse while the card's registry owner differs. `x402.unlinkDevice` still sweeps before revoking | N10, N11, N15/P10, `test_reregistered_hash_cannot_take_leftover_escrow` |
| E6 | Claim blocked by volume | Many small `authorize` payments (or one in a token that can't be paid out) to one merchant | Pending payments are a queue per (merchant, token); `claim` pays at most 25 per call and keeps its place, so one token never blocks another and no call grows without bound. Prefer `pay`, which has no claim step | `test_claim_pays_in_bounded_batches`, `test_other_token_payments_do_not_block_claim` |
| E7 | Nonce exhaustion | A stolen agent key pays once with nonce `u64::MAX`, so the slot can never pay again | A nonce must be above the last one and at most one day ahead of ledger time (`NonceTooFar`) | `test_max_u64_nonce_rejected` |
| E4 | Payment to an account that can't hold the token | A USDC `pay` to a wallet without a USDC trustline | The token transfer fails and the whole call reverts (debit included); the POS adds the trustline first | `test_pay_*` |
| E5 | Upgrade or admin abuse | Admin changes contract code | The contracts expose no upgrade or admin-withdraw function; a fix means a redeploy with new IDs, published in `deploy-evidence/` | `lib.rs` of each contract |
| Q1 | Malicious QR Ph / Gaian transaction | The order or unsigned XDR returned through the gateway pays more, pays someone else, adds an operation, never expires or uses a fee bump | The order must match the quote the user confirmed (USDC amount; for XLM a limit no higher than the live price + 2 % shown before signing). `checkGaianTransaction` refuses a transaction that never expires or outlives the order, a token payment when XLM was chosen, fee bumps, a foreign source, fees above 0.1 XLM, a memo other than the order's, any operation other than a payment or path payment to the order's deposit address, a wrong asset, a foreign op source, a total spend above the confirmed amount (USDC) or limit (XLM), or a delivered total different from the quoted settlement. **Trust assumption:** the deposit address and memo come from the gateway's order. The wallet can't check them against another source, so for who gets paid it trusts the gateway and Gaian | `frontend/tests/28-gaian-tx.test.ts` |
| Q2 | QR code swapped on the counter | A sticker over the shop's QR Ph code | The review screen shows the merchant name, city and amount decoded from the QR and Gaian's quote before signing; the QR's CRC is checked | `frontend/tests/27-qrph.test.ts` |
| W1 | Swap price manipulation | A thin DEX path returns far less than quoted | `minReceive` (quote minus slippage, default 0.5 %, max 5 %) is enforced on-chain by `pathPaymentStrictSend`; the sheet shows the minimum and the route | `frontend/tests/26-swap.test.ts` |
| W2 | Fake token | A token with the code USDC from another issuer | Tokens are matched by code **and** issuer; the verified list (`KNOWN_ASSETS`) is per network; the sheet shows the issuer | `frontend/src/domain/assets.ts` |
| E8 | App opened from a link while locked | A `noirwallet://send?…` link cold-starts the app on the Send screen | The unlock state lives only in memory; every screen except setup and the lock redirects to `/lock` until the wallet is unlocked in this run | `frontend/tests/31-session-lock.test.ts` |
| S4 | Late NTAG 424 approval mistaken for a clone | The owner approves after the app was in the background | The tap counter is held as pending for that request and committed only when the request is paid or declined; the same tap under another request id is still a replay | `frontend/tests/22-payment-relay.test.ts` |
| X1 | Malicious website vs the extension | A page asks for the address or a signature through the injected provider (`inpage.js`, Freighter-style API) | The page gets nothing until the user approves the connection for that origin in the extension's own approval window; every `signTransaction`, `signAuthEntry` and `signMessage` needs a separate approval showing the decoded request, on the expected network; card and escrow actions are not exposed to pages. The approval window decodes every operation, including signer and threshold changes, claimable balances and every node of a Soroban authorization tree, flags transfers from the user's wallet, warns on anything it can't decode, and ignores clicks for 0.8 s after it opens (click-jacking). Password checks are serialized | `extension/src/background.ts` (`handleDapp`), `extension/tests/core.test.ts` |

**Worst case for one card:** its tap balance, at most `period_cap` per window, until the owner freezes
or revokes it. The window is fixed, so a key used right before and right after a window boundary can
spend up to 2 × `period_cap` in a short time. Defaults: 500 USDC a day for a USDC card, 1,000 XLM a day for an XLM card.

## Known gaps

- Contract `initialize` is a separate transaction from deploy. The redeploy script fails on
  `AlreadyInitialized`, so a front-run is visible; moving to `__constructor` is planned.
- The relay `result` signature covers the request id and time, not the body (single-use since the
  replay cache). A body-bound v2 subject is planned.
- The hosted gateway keeps relay state in memory: a restart drops open requests (they fail closed).

- No third-party audit (out of the Instaward's scope).
- A plain NTAG213/215/216 card can't prove a tap is fresh. Only NTAG 424 DNA gives auto-approve.
- The relay sees request metadata (device hash, payee, amount). It holds no keys, but it is a
  single operator; self-hosting `sdk/noir-api` removes that dependency.
- Wallet and agent keys are Ed25519 (`G...`), which a large quantum computer could break. Noir's
  contracts and Send already work with post-quantum smart wallets; the keys move at Stellar's
  Stage 2. See [quantum-readiness.md](quantum-readiness.md).
- A card that signs payments itself (JavaCard, P-256 via a Soroban account contract) would remove
  the need for the owner's phone to be online. That is planned as hardware outside this grant.

## Security review (2026-12-22)

Four parallel reviews (contracts, mobile app, gateway/relay, browser extension) found two high
issues in the contracts, two in the app and two in the gateway, plus medium and low items. All are
fixed except the known gaps above. The contracts were redeployed with the fixes, and the live
security matrix includes the new cases. The rows E3, E6–E8, D2–D3, R2–R3, I2, Q1, S4 and X1 describe
the resulting controls.

## On-chain monitoring plan

Everything below uses public contract events; no keys are needed.

| What | How | Alert when |
|------|-----|-----------|
| Every payment from a card | App: `cardPaymentNotices` turns `authorize`/`pay` events for the owner's cards into a notification with a Freeze action | Always (owner-facing) |
| Gateway / integrators | `NoirAgentClient.watch()` or signed webhooks (`sdk/noir-api`, see [api-reference.md](api-reference.md)) for `payment.authorized`, `payment.paid`, `payment.claimed`, `escrow.*`, `agent.*`, `device.*` | Forwarded to the subscriber |
| Token per event | Escrow event data carries the token (and the owner for defund/sweep), so alerts tell USDC from XLM and spot payments in unknown tokens | Any escrow event in a token outside the verified list |
| Unusual volume | Count `pay` + `authorize` events per device per hour from the watcher | Above the device's daily cap pace, or many refused simulations from one requester at the relay |
| Policy changes | `agent.registered` / `agent.revoked` events | Any change not made from the owner's phone in the last minute |
| Contract health | The live security matrix (`npm run test:security-matrix`) after every redeploy, evidence written to `deploy-evidence/` | Any row not matching its expected result |
| Relay health | ECS service health check and logs (rate-limit hits, 401/403 counts) | Error rate or 403 spike |

Explorer views for manual checks: the contract pages linked from the deploy record on stellar.expert.
