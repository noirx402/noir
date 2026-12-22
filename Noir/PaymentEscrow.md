---
tags: [contract, soroban]
---

# PaymentEscrow

A [[Smart Contracts|Soroban contract]]. Escrow-based settlement — wallet pre-funds, agent authorizes payments instantly, merchants claim in batch.

Source: `backend/contracts/payment_escrow/src/lib.rs`

## Methods (real signatures — see [[_AI Build Guide - Contracts]])

- `initialize(admin, agent_registry_id, device_registry_id)` — **takes BOTH registry IDs** (README wrong); `admin.require_auth()`; panics `AlreadyInitialized`
- `fund_escrow(token, wallet, device_hash, amount)` — `wallet.require_auth()`; device must be registered (`DeviceNotRegistered`). On an **empty** escrow records the device's current [[DeviceRegistry]] owner as the **escrow owner** (`EscrowOwner`) and `token` as the escrow token. A funded escrow only takes more of the same token (`InvalidAsset`) and only while the registry owner is still the escrow owner (`NotDeviceOwner`). `token.transfer(wallet→contract)`; `EscrowBalance[device] += amount` (checked, `Overflow`)
- `authorize(agent, device_hash, merchant, asset, amount, nonce)` — `agent.require_auth()`; **nonce replay guard** (`DuplicateAuth`) and nonce at most one day ahead of ledger time in ms (`NonceTooFar = 14`); enforces the **full constrained policy** via [[AgentRegistry]] `check_payment` (agent match + asset match + amount>0 + within cap + not expired → `AgentNotAuthorized` on any failure); policy must be granted by the current owner, and the escrow owner must be that same owner (`NotDeviceOwner`); **daily limit** (`PeriodCapExceeded = 12`); `InsufficientBalance`; also refuses unregistered/revoked devices (`DeviceNotRegistered`), the escrow as merchant (`InvalidRecipient = 10`) and an asset other than the escrow's token (`InvalidAsset = 9`); deducts; appends a pending `Payment` to the **(merchant, token)** queue (persistent). No transfer here.
- `pay(agent, device_hash, recipient, asset, amount, nonce)` — same checks/debit as `authorize` (shared `debit_card`), then transfers straight to `recipient`; no claim.
- `claim(token, merchant)` — `merchant.require_auth()`; pays the oldest pending payments in `token`, **at most 25 per call** (`MAX_CLAIM_BATCH`), keeps its place; call again while `pending_count > 0`. `NothingToClaim` on an empty queue. Other tokens' queues untouched.
- `defund_escrow(token, device_hash, amount)` — **escrow owner** (recorded at funding, not re-read from the registry) `require_auth`; `InsufficientBalance` check; refunds that owner. Works after device revoke or re-registration. `NotDeviceOwner` if never funded.
- `sweep_on_revoke(token, device_hash) -> i128` — **no agent arg** (changed 2026-12-22). Escrow owner `require_auth`; looks up the policy itself and refuses with `AgentStillActive` while a live policy **granted by the escrow owner** exists (a policy from a later registrant doesn't block it); otherwise transfers the **entire** balance to the escrow owner and zeroes it. Returns the swept amount (0 if empty / never funded).
- Views: `balance_of(device_hash) -> i128` · `escrow_token(device_hash) -> Option<Address>` · `escrow_owner(device_hash) -> Option<Address>` · `pending_balance(merchant, token) -> i128` (per-token running total) · `pending_count(merchant, token) -> u32` · `period_remaining(device_hash, agent) -> (i128 remaining, u64 start, u64 end)` (`-1` = no daily limit; never below 0 otherwise)

`Payment`: `device_hash, asset, amount, timestamp`. Errors: `AlreadyInitialized=1, InsufficientBalance=2, AgentNotAuthorized=3, NotDeviceOwner=4, NothingToClaim=5, DuplicateAuth=6, AgentStillActive=7, DeviceNotRegistered=8, InvalidAsset=9, InvalidRecipient=10, InvalidAmount=11, PeriodCapExceeded=12, Overflow=13, NonceTooFar=14`.

Events (data is a map since 2026-12-22): `fund {amount, token}`, `authorize {amount, token}`, `pay {amount, token}`, `claim {token, total}`, `defund {amount, owner, token}`, `sweep {balance, owner, token}`.

> Pending payments are **persistent** since 2026-10-21. Each device balance is bound to the token it was funded in (`EscrowToken`) and to the owner who held the device then (`EscrowOwner`, 2026-12-22): only that owner can withdraw, and nobody else can fund or spend it while it holds a balance. Config is instance storage; every write bumps TTL to ~30 days. `nonce` must strictly increase per (device, agent) — the on-chain replay protection.
> The `agent_registry` and `device_registry` import modules in `lib.rs` are `pub` so integration tests can deploy the real dependency contracts.

## Relationships

- Depends on [[AgentRegistry]] (`check_payment`/`get_policy` on authorize/pay, `get_policy` + `is_auth` on the sweep guard) to authorize agents
- Depends on [[DeviceRegistry]] (`get_owner`) on fund (records the escrow owner) and on every payment
- Drives [[Flow - Escrow Payment]] and [[Flow - Tap to Pay]]
- On revocation: owner calls `agent_registry.revoke_agent` then `payment_escrow.sweep_on_revoke` to pull all device funds back to the main account
- ⚠️ **Sweep BEFORE `device_registry.revoke`.** Since 2026-12-22 a revoke no longer strands funds (defund/sweep pay the recorded escrow owner), but a leftover balance blocks the tag's next owner from funding or paying until it's withdrawn. The app keeps the order revoke_agent → sweep_on_revoke → revoke in `x402.unlinkDevice`. See [[Flow - Escrow Payment]].

## App calls ([[x402]])

| App function | Contract call | Notes |
|---|---|---|
| `fundEscrow` | `fund_escrow(XLM SAC, wallet, device_hash, i128)` | pre-checks spendable balance (reserve-aware); waits for finality |
| `withdrawEscrow` | `defund_escrow(XLM SAC, device_hash, i128)` | "Withdraw all to wallet" on Agent Detail |
| `getEscrowBalance` | `balance_of(device_hash)` | simulated from the owner wallet (agent account may not exist yet) |
| `unlinkDevice` | revoke_agent → `sweep_on_revoke` → device revoke | read-gated, idempotent, retry-safe |
| `authorizeFromEscrow` | `authorize(agent, …, nonce)` | owner's phone paying a relayed tap; nonce persisted before submit |
| `getDailyRemaining` | `period_remaining(device_hash, agent)` | "Left today" on the card screen |
| `claimPayments` | `claim(XLM SAC, merchant)` | POS "waiting to claim" row |

## Deployed IDs

- testnet: `CDGWVPYSBTTXPDLX667MGNVQGNEZHHLUKTLOIXWWOBOT5TUOFAMARH5S`
- mainnet: `CCEIB2BLMHK7N7OX23HJ3RCMJBP2NLBMMBGUA6SB5IWJJ6JEWH6ZZPK3`
