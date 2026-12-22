# Threat model and on-chain monitoring

Scope: the three Soroban contracts on Stellar Testnet, the React Native wallet, the Chrome
extension, and the payment relay / Gaian gateway (`sdk/noir-api`). Written in the STRIDE style
used by the [Stellar security docs](https://developers.stellar.org/docs/build/security-docs/).
Current deployment: [`deploy-evidence/deploy-testnet-20261222T000021Z.md`](../deploy-evidence/deploy-testnet-20261222T000021Z.md).

The contracts have not had a third-party audit. Their defences are the checks below, the 77
contract tests (`cargo test` in `backend/`) and the live security matrix
(`sdk/agent-sdk/tests/security-matrix.testnet.test.ts`).

## What we protect

| Asset | Where it lives | Who can move it |
|-------|----------------|-----------------|
| Main wallet key | Owner's phone: iOS Keychain / Android Keystore, encrypted with the wallet password | The owner only |
| Card agent key | Owner's phone, secure storage, one per card | The owner's phone, within the card's on-chain policy |
| Tap balance (escrow) | `payment_escrow`, per card, one token (USDC or XLM) | The card's agent within the policy (`authorize` / `pay`); the owner (`defund_escrow`, `sweep_on_revoke`) |
| Card policy | `agent_registry` | The device's owner only |
| Pending merchant payments | `payment_escrow` | The merchant (`claim`) |

Noir's servers hold no keys and no funds (see [custody.md](custody.md)). The NFC card holds no key
and no money: an NTAG213/215/216 only identifies the card, and an NTAG 424 DNA adds a per-tap proof (SUN).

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
| D2 | Spam requests | Flooding the owner with approval prompts | Requests must be signed; relay rate limit (240/min); 60 s expiry; replayed nonces dropped | `sdk/noir-api` tests |
| E1 | Replay | The same `authorize`/`pay` is submitted twice | Strictly increasing nonce per (device, agent), shared by `authorize` and `pay` | N6, N14b |
| E2 | Stolen phone | A thief with the owner's unlocked phone | Wallet password (or opt-in device unlock) gates keys; Freeze and revoke from a restored wallet; the most a card can lose is its tap balance within its limits | `docs/custody.md` |
| E3 | Stranded funds | Revoking a device while its escrow holds money | `x402.unlinkDevice` runs revoke_agent → sweep_on_revoke → device revoke; each step is read-checked first | N10, N11 |
| E4 | Payment to an account that can't hold the token | A USDC `pay` to a wallet without a USDC trustline | The token transfer fails and the whole call reverts (debit included); the POS adds the trustline first | `test_pay_*` |
| E5 | Upgrade or admin abuse | Admin changes contract code | The contracts expose no upgrade or admin-withdraw function; a fix means a redeploy with new IDs, published in `deploy-evidence/` | `lib.rs` of each contract |

**Worst case for one card:** its tap balance, at most `period_cap` per day, until the owner freezes
or revokes it. Defaults: 500 USDC a day for a USDC card, 1,000 XLM a day for an XLM card.

## Known gaps

- No third-party audit (out of the Instaward's scope).
- A plain NTAG213/215/216 card can't prove a tap is fresh. Only NTAG 424 DNA gives auto-approve.
- The relay sees request metadata (device hash, payee, amount). It holds no keys, but it is a
  single operator; self-hosting `sdk/noir-api` removes that dependency.
- A card that signs payments itself (JavaCard, P-256 via a Soroban account contract) would remove
  the need for the owner's phone to be online. That is planned as hardware outside this grant.

## On-chain monitoring plan

Everything below uses public contract events; no keys are needed.

| What | How | Alert when |
|------|-----|-----------|
| Every payment from a card | App: `cardPaymentNotices` turns `authorize`/`pay` events for the owner's cards into a notification with a Freeze action | Always (owner-facing) |
| Gateway / integrators | `NoirAgentClient.watch()` or signed webhooks (`sdk/noir-api`, see [api-reference.md](api-reference.md)) for `payment.authorized`, `payment.paid`, `payment.claimed`, `escrow.*`, `agent.*`, `device.*` | Forwarded to the subscriber |
| Unusual volume | Count `pay` + `authorize` events per device per hour from the watcher | Above the device's daily cap pace, or many refused simulations from one requester at the relay |
| Policy changes | `agent.registered` / `agent.revoked` events | Any change not made from the owner's phone in the last minute |
| Contract health | The live security matrix (`npm run test:security-matrix`) after every redeploy, evidence written to `deploy-evidence/` | Any row not matching its expected result |
| Relay health | ECS service health check and logs (rate-limit hits, 401/403 counts) | Error rate or 403 spike |

Explorer views for manual checks: the contract pages linked from the deploy record on stellar.expert.
