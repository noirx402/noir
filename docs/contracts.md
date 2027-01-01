# Smart Contract Reference

The three Soroban contracts in [`backend/contracts/`](../backend/contracts/). This page is the public interface reference: every function, argument, error code, event and storage key, taken from the Rust source. If this page and the source ever disagree, the source wins.

| Contract | Source | Tests | Testnet ID (2026-12-22 deploy) |
|----------|--------|-------|--------------------------------|
| `device_registry` | [`device_registry/src/lib.rs`](../backend/contracts/device_registry/src/lib.rs) | 10 | [`CBSEXG7OVANQGTA2GVJZBDZ7VTDNKVAN46UJZZT34IE655A24NAMAYEL`](https://stellar.expert/explorer/testnet/contract/CBSEXG7OVANQGTA2GVJZBDZ7VTDNKVAN46UJZZT34IE655A24NAMAYEL) |
| `agent_registry` | [`agent_registry/src/lib.rs`](../backend/contracts/agent_registry/src/lib.rs) | 26 | [`CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG`](https://stellar.expert/explorer/testnet/contract/CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG) |
| `payment_escrow` | [`payment_escrow/src/lib.rs`](../backend/contracts/payment_escrow/src/lib.rs) | 52 | [`CA2H2JZZSS3D4B74QZLF4K7AJZO5M42K22YBI66DPBOAYA62WHDHUY4R`](https://stellar.expert/explorer/testnet/contract/CA2H2JZZSS3D4B74QZLF4K7AJZO5M42K22YBI66DPBOAYA62WHDHUY4R) |

WASM hashes and deploy transactions: [`deploy-evidence/deploy-testnet-20261222T070907Z.md`](../deploy-evidence/deploy-testnet-20261222T070907Z.md).

> [!WARNING]
> **Live Testnet runs the hardened escrow.** Redeployed on 2026-12-22 ([deploy record](../deploy-evidence/deploy-testnet-20261222T070907Z.md)) with the [security-review fixes](#escrow-hardening-2026-12-22) on top of the daily limit and `pay`. The interface changed: `sweep_on_revoke(token, device_hash)` has no agent argument, `pending_balance` takes a token, and event data is a map. Earlier IDs (2026-12-21, 2026-12-22 `pay` deploy, 2026-10-24) are retired; their balances and policies do not carry over.

## Conventions

- **`device_hash: BytesN<32>`** is `SHA-256(tag UID string)`, computed off-chain (see [NFC hardware](nfc-hardware.md#how-a-tag-becomes-a-device_hash)). The raw UID never goes on-chain.
- **Amounts are `i128` in stroops** of the token contract (1 XLM = 10,000,000 stroops). Token arguments are Stellar Asset Contract (SAC) addresses; for native XLM on Testnet use `stellar contract id asset --asset native --network testnet`.
- **Auth.** Every state-changing call starts with `require_auth()` on the party whose consent it needs. The app never enforces authorization on its own.
- **Errors** reach clients as `Error(Contract, #N)`. The app maps them to user-facing text in [`frontend/src/domain/contractErrors.ts`](../frontend/src/domain/contractErrors.ts).
- **Storage.** Contract configuration (admin, registry IDs) is `instance` storage; everything else is `persistent`. Every write bumps the entry's TTL to ~30 days (re-bumped when it drops below ~29), so balances, pending payments and nonces in use are never archived. Pending merchant payments used to be `temporary` and could expire unclaimed; they are persistent since the Week 4 fixes.

---

## device_registry

Maps a hashed NFC device to its owner wallet and agent, and keeps a dense per-wallet index of devices.

### Types

```rust
pub struct DeviceInfo {
    pub owner: Address,
    pub agent: Address,
    pub status: u32,      // 0 = active
    pub created_at: u64,  // ledger timestamp at registration
}

/// Sprint 2: the tag's hardware profile, stored apart from DeviceInfo so the
/// record agent_registry and payment_escrow read is unchanged.
pub struct TagProfile {
    pub model: u32,  // 0 unknown, 1 NTAG213, 2 NTAG215, 3 NTAG216, 4 NTAG424 DNA
    pub sun: bool,   // every tap proven with an NTAG 424 DNA SUN message (model 4 only)
}

enum DataKey { Admin, WalletDeviceCount(Address), WalletDeviceByIndex(Address, u32), Device(BytesN<32>), Profile(BytesN<32>) }
```

### Functions

| Function | Auth | Behaviour | Errors |
|----------|------|-----------|--------|
| `initialize(admin: Address)` | `admin` | Stores the admin once. | `AlreadyInitialized` |
| `register(wallet: Address, device_hash: BytesN<32>, agent: Address)` | `wallet` | Records `DeviceInfo { owner: wallet, agent, status: 0 }` and appends the hash to the wallet's index. Emits `register`. | `AlreadyRegistered` |
| `register_with_profile(wallet, device_hash, agent, profile: TagProfile)` | `wallet` | `register` plus the tag's hardware profile, in one transaction. Emits `register` and `profile`. | `InvalidProfile`, `AlreadyRegistered` |
| `set_profile(wallet, device_hash, profile: TagProfile)` | `wallet` (owner) | Records or changes the profile of a registered device, e.g. `sun: true` once its NTAG 424 DNA tap proof is set up. Emits `profile`. | `InvalidProfile`, `DeviceNotFound`, `NotOwner` |
| `get_profile(device_hash) -> TagProfile` | — | The profile; `{ model: 0, sun: false }` for a device registered without one. | `DeviceNotFound` |
| `revoke(wallet: Address, device_hash: BytesN<32>)` | `wallet` | Deletes the device entry and its profile, compacts the wallet index, so the tag can be registered again. Emits `revoke`. | `DeviceNotFound`, `NotOwner` |
| `get_device(device_hash) -> DeviceInfo` | — | Read the full record. | `DeviceNotFound` |
| `get_owner(device_hash) -> Address` | — | Owner wallet. `payment_escrow` reads it when an escrow is first funded (to record the escrow owner) and on every payment. | `DeviceNotFound` |
| `get_agent(device_hash) -> Address` | — | Agent recorded at registration. | `DeviceNotFound` |
| `is_authorized(device_hash, agent) -> bool` | — | `true` if `agent` matches and `status == 0`; `false` for unknown devices. | — |
| `wallet_device_count(wallet) -> u32` | — | Number of devices owned by `wallet`. | — |
| `wallet_device_at(wallet, index: u32) -> BytesN<32>` | — | Device hash at `index` (0-based). | `DeviceNotFound` |

### Errors

| Code | Name | When |
|------|------|------|
| 1 | `AlreadyInitialized` | `initialize` called twice |
| 2 | `DeviceNotFound` | Unknown `device_hash` |
| 3 | `NotOwner` | `revoke` by a wallet that does not own the device |
| 4 | `AlreadyRegistered` | `register` for a hash that already exists (duplicate registration) |
| 5 | `InvalidProfile` | Unknown tag model number, or `sun: true` on a tag that isn't an NTAG 424 DNA |

### Events

| Topics | Data |
|--------|------|
| `("register", device_hash)` | `agent: Address` |
| `("revoke", device_hash)` | — |
| `("profile", device_hash)` | `TagProfile` |

---

## agent_registry

Holds the **constrained delegated-payment policy** for each device. `check_payment` is the single predicate `payment_escrow` trusts.

### Types

```rust
pub struct AgentPolicy {
    pub owner: Address,     // wallet that granted it (device owner at registration)
    pub agent: Address,     // the authorized signing key
    pub max_amount: i128,   // per-payment cap; 0 = uncapped
    pub asset: Address,     // the only token the agent may spend
    pub expires_at: u64,    // absolute ledger timestamp; 0 = never expires
    pub period_secs: u64,   // length of the spending window (e.g. 86400); 0 when no period cap
    pub period_cap: i128,   // most the agent may pay per window; 0 = no daily limit
}

enum DataKey { Admin, DeviceRegistry, AgentMap(BytesN<32>) }
```

### Functions

| Function | Auth | Behaviour | Errors |
|----------|------|-----------|--------|
| `initialize(admin: Address, device_registry_id: Address)` | `admin` | Stores the admin and the device registry it checks ownership against, once. | `AlreadyInitialized` |
| `register_agent(wallet, device_hash, agent, max_amount: i128, asset: Address, expires_at: u64, period_secs: u64, period_cap: i128)` | `wallet` | `wallet` must own `device_hash` in `device_registry`. Stores the policy with `owner = wallet`. Rejects `max_amount < 0`, a non-zero `expires_at` that is not in the future, `period_cap < 0`, a `period_cap` with `period_secs = 0`, and a `max_amount` above a non-zero `period_cap`. `period_cap = 0` means no daily limit. A policy left by a previous owner of the tag is replaced; one from `wallet` itself is `AlreadyRegistered`. Emits `agent_reg`. | `InvalidPolicy`, `NotOwner`, `AlreadyRegistered` |
| `revoke_agent(wallet, device_hash)` | `wallet` | `wallet` must be the policy's `owner`. Deletes the policy. After this, `is_auth` and `check_payment` return `false`. Works after the device itself is revoked. Emits `agent_rev`. | `AgentNotFound`, `NotOwner` |
| `get_policy(device_hash) -> AgentPolicy` | — | Read the full policy. | `AgentNotFound` |
| `get_agent(device_hash) -> Address` | — | `get_policy(..).agent`. | `AgentNotFound` |
| `is_auth(device_hash, agent) -> bool` | — | `agent` matches **and** not expired. | — |
| `check_payment(device_hash, agent, asset, amount: i128) -> bool` | — | `agent` matches **and** `asset` matches **and** `amount > 0` **and** (`max_amount == 0` or `amount <= max_amount`) **and** not expired. | — |

Expiry: a policy is expired when `expires_at != 0 && ledger.timestamp() > expires_at`.

### Errors

| Code | Name | When |
|------|------|------|
| 1 | `AlreadyInitialized` | `initialize` called twice |
| 2 | `AgentNotFound` | No policy for `device_hash` |
| 3 | `AlreadyRegistered` | A policy already exists for `device_hash` (revoke first) |
| 4 | `InvalidPolicy` | Negative `max_amount`, or `expires_at` already in the past |
| 5 | `NotOwner` | `register_agent` by a wallet that does not own the device, or `revoke_agent` by a wallet that did not grant the policy |

### Events

| Topics | Data |
|--------|------|
| `("agent_reg", device_hash)` | `agent: Address` |
| `("agent_rev", device_hash)` | — |

---

## payment_escrow

Holds a pre-funded balance per device, authorizes in-policy payments with nonce replay protection, batch-settles to merchants, and returns funds to the escrow owner (the device owner recorded when the escrow was funded). It calls the other two contracts through `contractimport!`, so they must be built first ([build order](deployment.md#1-build)).

### Types

```rust
pub struct Payment { pub device_hash: BytesN<32>, pub asset: Address, pub amount: i128, pub timestamp: u64 }

enum DataKey {
    Admin, AgentRegistry, DeviceRegistry,          // instance
    EscrowBalance(BytesN<32>),                     // persistent
    EscrowToken(BytesN<32>),                       // persistent, token the balance is held in
    EscrowOwner(BytesN<32>),                       // persistent, device owner when the escrow was funded
    PendingHead((Address, Address)),               // persistent, per (merchant, token): next index to pay out
    PendingTail((Address, Address)),               // persistent, per (merchant, token): last index handed out
    PendingTotal((Address, Address)),              // persistent, per (merchant, token): sum of queued amounts
    PendingPayment((Address, Address, u32)),       // persistent, per (merchant, token, index)
    AuthNonce((BytesN<32>, Address)),              // persistent, per device + agent
    PeriodSpend((BytesN<32>, Address)),            // persistent, per device + agent: { window_start, spent }
}

pub const MAX_CLAIM_BATCH: u32 = 25;               // most pending payments one claim pays out
pub const MAX_NONCE_LEAD_MS: u64 = 86_400_000;     // how far a nonce may run ahead of ledger time (ms)
```

### Functions

| Function | Auth | Behaviour | Errors |
|----------|------|-----------|--------|
| `initialize(admin, agent_registry_id: Address, device_registry_id: Address)` | `admin` | Stores the admin and both registry IDs once. | `AlreadyInitialized` |
| `fund_escrow(token, wallet, device_hash, amount: i128)` | `wallet` | `amount > 0`; `device_registry.get_owner(device_hash)` must succeed. On an empty escrow, records that owner as the **escrow owner** and `token` as the escrow token. A funded escrow only takes more of the same token, and only while the device's registry owner is still the escrow owner. Transfers `amount` from `wallet` (anyone may top up) into the contract and credits the device balance. Emits `fund`. | `InvalidAmount`, `DeviceNotRegistered`, `InvalidAsset`, `NotDeviceOwner`, `Overflow` |
| `authorize(agent, device_hash, merchant, asset, amount: i128, nonce: u64)` | `agent` | 1. `nonce > last_nonce(device, agent)` or `DuplicateAuth`, and `nonce <= ledger_timestamp * 1000 + MAX_NONCE_LEAD_MS` or `NonceTooFar`; stores the nonce. 2. `merchant` is not the escrow contract or `InvalidRecipient`. 3. Device registered or `DeviceNotRegistered`. 4. `agent_registry.check_payment(...)` and the policy's `owner` is the device's current owner, or `AgentNotAuthorized`. 5. If the escrow has an owner, it is that same current owner, or `NotDeviceOwner`. 6. `asset` is the escrow's token or `InvalidAsset`. 7. With a `period_cap`, the window resets once `now >= window_start + period_secs`, and `spent + amount <= period_cap` or `PeriodCapExceeded`. 8. Balance `>= amount` or `InsufficientBalance`. Deducts the balance and appends a pending `Payment` to the `(merchant, asset)` queue. Emits `authorize`. | `DuplicateAuth`, `NonceTooFar`, `InvalidRecipient`, `DeviceNotRegistered`, `AgentNotAuthorized`, `NotDeviceOwner`, `InvalidAsset`, `PeriodCapExceeded`, `InsufficientBalance`, `Overflow` |
| `pay(agent, device_hash, recipient, asset, amount: i128, nonce: u64)` | `agent` | The same checks 1–8 as `authorize` (one shared routine, one nonce sequence, one daily window), then transfers `amount` of the card's token from the escrow to `recipient` in the same call: no pending payment, no `claim`. Any address can receive; one that can't hold the token (no trustline) makes the transfer fail and the whole call revert. Emits `pay`. | as `authorize` |
| `claim(token, merchant)` | `merchant` | Pays out the merchant's oldest pending payments in `token`, **at most `MAX_CLAIM_BATCH` (25) per call**, in one token transfer, and keeps its place in the queue. If `pending_count` is still above zero afterwards, call again. Payments in another token sit in their own queue and are untouched. Emits `claim`. | `NothingToClaim`, `Overflow` |
| `defund_escrow(token, device_hash, amount: i128)` | escrow owner | The escrow owner (recorded at funding, not re-read from `device_registry`) withdraws part of the balance, in the escrow's token. Works after the device was revoked or re-registered by someone else. Emits `defund`. | `NotDeviceOwner` (never funded), `InvalidAmount`, `InvalidAsset`, `InsufficientBalance` |
| `sweep_on_revoke(token, device_hash) -> i128` | escrow owner | Refuses with `AgentStillActive` while `agent_registry` holds a live (unexpired) policy for the device granted by the escrow owner; the contract looks this up itself. A policy granted by someone else does not block it. Otherwise transfers the **entire** balance (in the escrow's token) to the escrow owner and returns it; returns `0` and moves nothing for an empty or never-funded escrow. Emits `sweep` when it moves funds. | `AgentStillActive`, `InvalidAsset` |
| `escrow_token(device_hash) -> Option<Address>` | — | Token the device's escrow is held in, if it was ever funded. | — |
| `escrow_owner(device_hash) -> Option<Address>` | — | Address that can withdraw the escrow (the device owner when it was funded), if it was ever funded. | — |
| `balance_of(device_hash) -> i128` | — | Current escrow balance. | — |
| `pending_balance(merchant, token) -> i128` | — | Sum of the merchant's pending, unclaimed payments in `token` (a running total per token). | — |
| `pending_count(merchant, token) -> u32` | — | How many payments in `token` wait for the merchant to claim. | — |
| `period_remaining(device_hash, agent) -> (i128, u64, u64)` | — | What the agent can still pay in the current window (never below 0), and the window's start and end. `-1` remaining when the policy has no period cap. | `AgentNotAuthorized` if no policy |

### Errors

| Code | Name | When |
|------|------|------|
| 1 | `AlreadyInitialized` | `initialize` called twice |
| 2 | `InsufficientBalance` | `authorize`, `pay` or `defund_escrow` for more than the device balance |
| 3 | `AgentNotAuthorized` | `check_payment` failed: wrong or revoked agent, wrong asset, `amount <= 0`, over the cap, or expired |
| 4 | `NotDeviceOwner` | `fund_escrow` top-up, `authorize` or `pay` while the device's registry owner differs from the escrow owner (the previous owner must withdraw first); `defund_escrow` on an escrow that was never funded |
| 5 | `NothingToClaim` | `claim` with no pending payments |
| 6 | `DuplicateAuth` | `authorize` / `pay` nonce not strictly greater than the last one (replay) |
| 7 | `AgentStillActive` | `sweep_on_revoke` while the escrow owner's policy for the device is live |
| 8 | `DeviceNotRegistered` | `fund_escrow`, `authorize` or `pay` for a device `device_registry` does not know (never registered or revoked) |
| 9 | `InvalidAsset` | Token differs from the one the device's escrow is held in |
| 10 | `InvalidRecipient` | `authorize` / `pay` with the escrow contract as recipient |
| 11 | `InvalidAmount` | `fund_escrow` / `defund_escrow` with `amount <= 0` |
| 12 | `PeriodCapExceeded` | `authorize` / `pay` past the policy's `period_cap` in the current window (daily limit) |
| 13 | `Overflow` | An amount or index sum would overflow |
| 14 | `NonceTooFar` | Nonce more than `MAX_NONCE_LEAD_MS` (one day, in ms) ahead of the ledger clock |

### Events

Event data is a map (`#[contractevent]` structs), not a bare number.

| Topics | Data (map) |
|--------|------------|
| `("fund", device_hash)` | `{ amount, token }` |
| `("authorize", device_hash, merchant)` | `{ amount, token }` |
| `("pay", device_hash, recipient)` | `{ amount, token }` |
| `("claim", merchant)` | `{ token, total }` |
| `("defund", device_hash)` | `{ amount, owner, token }` — `owner` received the funds |
| `("sweep", device_hash)` | `{ balance, owner, token }` — `owner` received the funds |

---

## Call order

```
device_registry.register          (owner signs)
agent_registry.register_agent     (owner signs; sets cap / asset / expiry)
payment_escrow.fund_escrow        (owner signs)
  ── tap ──
payment_escrow.authorize          (agent signs; nonce + policy + balance)
payment_escrow.claim              (merchant signs; batch settlement)

Unlink safely:
agent_registry.revoke_agent → payment_escrow.sweep_on_revoke → device_registry.revoke
```

## Week 4 security fixes

Found in the 2026-10-21 audit, fixed in source, each with a regression test that failed before the fix. **Live on Testnet only after the next redeploy.**

| Bug on the 2026-10-07 deploy | Impact | Fix | Regression tests |
|------------------------------|--------|-----|------------------|
| Escrow balances were not tied to a token | **Critical.** Fund your own device with a token you issue, then `defund_escrow` / `sweep_on_revoke` the same amount in XLM: drains everyone's escrow | Balance bound to its token (`EscrowToken`); every movement must use it (`InvalidAsset`); payments carry their asset and `claim` pays only that asset | `test_cross_asset_defund_rejected`, `test_cross_asset_sweep_rejected`, `test_fund_with_second_asset_rejected`, `test_claim_only_pays_the_payment_asset` |
| `register_agent` / `revoke_agent` did not check device ownership | **Critical.** A stranger revokes the owner's agent, registers their own and `authorize`s the owner's escrow to themselves | `agent_registry` checks ownership in `device_registry` (`NotOwner`); escrow refuses a policy whose `owner` is not the device's current owner | `test_agent_hijack_rejected`, `test_register_for_someone_elses_device_rejected`, `test_revoke_by_stranger_rejected`, `test_stale_policy_after_ownership_change_rejected` |
| `authorize` never consulted `device_registry` | A revoked device could still pay while its agent policy was on file | `authorize` requires a registered device (`DeviceNotRegistered`) | `test_revoked_device_rejected` |
| Pending payments in `temporary` storage | An unclaimed payment expired with its funds already debited: stranded in the contract | Persistent storage | `test_late_claim_still_pays` |
| No recipient / amount checks | Paying the escrow itself locks funds; zero or negative amounts reached the token | `InvalidRecipient`, `InvalidAmount` | `test_escrow_as_merchant_rejected`, `test_nonpositive_fund_rejected`, `test_negative_defund_rejected` |

What the policy still does **not** restrict: which merchant an agent pays. Any address other than the escrow itself is accepted; the agent key is trusted to choose the merchant within its cap. A merchant allow-list in `AgentPolicy` is the natural extension.

## Daily limit (added 2026-12-21)

Issue D of the non-custodial review: a per-payment cap alone lets a stolen agent key drain an escrow in many small payments. `AgentPolicy` now carries `period_secs` and `period_cap`, and `payment_escrow.authorize` keeps a fixed-window spend counter per (device, agent). A refused payment counts for nothing; a new policy for the same agent keeps the current window's spend, so revoking and re-registering doesn't reset the limit.

**Breaking:** `register_agent` takes 8 arguments. Clients must use `@noirx402/agent-sdk` 0.4.0+. Live on Testnet since the 2026-12-21 redeploy ([record](../deploy-evidence/deploy-testnet-20261221T130728Z.md)); the 2026-10-24 deployment took 6.

| Test | Checks |
|------|--------|
| `test_period_cap_stored_in_policy`, `test_period_secs_ignored_without_a_cap` | policy round-trip |
| `test_period_cap_without_window_rejected`, `test_negative_period_cap_rejected`, `test_per_payment_cap_above_period_cap_rejected` | `InvalidPolicy` |
| `test_period_cap_blocks_the_payment_over_it`, `test_period_cap_error_code` | `PeriodCapExceeded` (#12) |
| `test_period_cap_resets_after_the_window`, `test_zero_period_cap_means_no_period_limit`, `test_refused_payment_does_not_use_the_period_cap` | window and accounting |

Live check: rows N13, P7 and P8 in `sdk/agent-sdk/tests/security-matrix.testnet.test.ts`.

> [!WARNING]
> Keep the safe unlink order shown above (`x402.unlinkDevice` does). Since the 2026-12-22 hardening, `defund_escrow` and `sweep_on_revoke` pay the escrow owner recorded at funding, so revoking the device first no longer strands funds, but a leftover balance blocks the tag's next owner from funding or paying until the previous owner withdraws it.

## Direct payment: `pay` (added 2026-12-22)

`authorize` leaves a tap payment pending until the merchant calls `claim`. `pay` runs exactly the same checks and debit, then pays the recipient in the same transaction. The app uses `pay` and falls back to `authorize` + `claim` only on an escrow deployed before it existed (the missing function fails at simulation, before anything is signed, so the fallback can't pay twice).

There is no merchant registry: any address can receive. What bounds a payment is the owner-signed policy (per-payment cap, daily cap, expiry, token) and the escrow balance. On the owner's phone, auto-approve also needs a payee the owner approved by hand before, since the name in a payment request is typed by the requester.

Live on Testnet since the 2026-12-22 redeploy ([record](../deploy-evidence/deploy-testnet-20261222T000021Z.md)). Tests: `test_pay_*` in `payment_escrow/tests/integration.rs` (7); live rows P9 and N14a–c of the security matrix.

## Escrow hardening (2026-12-22)

From a security review of the three contracts (88 tests, was 77). Live on Testnet since the second 2026-12-22 redeploy ([record](../deploy-evidence/deploy-testnet-20261222T070907Z.md)).

| Area | What is now guaranteed | Tests |
|------|------------------------|-------|
| Escrow ownership | An escrow belongs to the device owner recorded when it was funded (`escrow_owner`). Only that address can withdraw it (`defund_escrow`, `sweep_on_revoke`), also after the device is revoked or the hash re-registered. Nobody else can top it up or spend it while it holds a balance (`NotDeviceOwner`). | `test_reregistered_hash_cannot_take_leftover_escrow`, `test_original_owner_can_defund_after_reregistration`, `test_escrow_owner_is_the_device_owner_not_the_funder` |
| Bounded claims | Pending payments queue per (merchant, token); `claim` pays at most 25 per call and resumes where it stopped, so a claim always fits in one transaction however many payments are queued, and a queue in one token never holds up another. | `test_claim_pays_in_bounded_batches`, `test_other_token_payments_do_not_block_claim` |
| Pending totals | `pending_balance(merchant, token)` is a per-token running total, never a sum across tokens; sums are checked (`Overflow`). | `test_claim_only_pays_the_payment_asset` |
| Nonce range | A nonce must be within one day of ledger time (`NonceTooFar`), so the (device, agent) slot can't be pushed to an unusable value. Millisecond timestamps (`Date.now()`) and small counters both fit. | `test_max_u64_nonce_rejected`, `test_ms_timestamp_nonces_accepted_within_a_day` |
| Sweep check | `sweep_on_revoke(token, device_hash)` looks up the live policy itself instead of trusting a caller-supplied agent; it refuses only while the escrow owner's own policy is live. | `test_sweep_refused_while_owner_policy_live`, `test_sweep_allowed_once_policy_expired` |
| Views and events | `period_remaining` never goes negative; event data carries the token (and the receiving owner for defund/sweep). | `test_period_remaining_clamped_after_cap_lowered`, `test_escrow_events_carry_token_and_owner` |
| Storage TTL | Config is in instance storage; instance and persistent entries are TTL-bumped on write, so cards in use are not archived. | — |

**Breaking:** `sweep_on_revoke` drops its `agent` argument, `pending_balance` takes a `token`, event data is a map. Known limit, documented in source: the daily cap is a fixed window, so up to 2× `period_cap` can move across a window boundary.

## Tag hardware profiles (Sprint 2 week 3, deployed 2026-12-29)

`device_registry` now records which tag a `device_hash` belongs to and whether
it proves its taps (NTAG 424 DNA SUN). Nothing existing changed: `register`,
`DeviceInfo` and every function `agent_registry` and `payment_escrow` call are
the same, so Sprint 1 registrations and tests are untouched (88 → 98 contract
tests, the 10 new ones in `device_registry/tests/integration.rs`).

The profile is informational on-chain: the contracts don't check SUN
themselves (the card keys stay on the owner's phone). The payment relay reads
`get_profile` and refuses a request without a tap proof for a card marked
`sun: true`; see [nfc-hardware.md](nfc-hardware.md#tap-authenticity-with-ntag-424-dna-sun).

Deployed with new IDs for all three contracts (agent_registry and
payment_escrow store the device_registry address at `initialize`):
`deploy-evidence/deploy-testnet-20261229T082922Z.md`. Live run:
`deploy-evidence/week3-sun-testnet-20261229T084053Z.md`.

## Invoking with the Stellar CLI

```bash
# Read a policy (simulation only, no fee)
stellar contract invoke --id CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG \
  --source <identity> --network testnet --send=no -- \
  get_policy --device_hash <64-hex-char hash>

# Check whether a payment would pass (amount in stroops)
stellar contract invoke --id CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG \
  --source <identity> --network testnet --send=no -- \
  check_payment --device_hash <hash> --agent <G…> --asset <SAC C…> --amount 10000000

# Escrow balance
stellar contract invoke --id CA2H2JZZSS3D4B74QZLF4K7AJZO5M42K22YBI66DPBOAYA62WHDHUY4R \
  --source <identity> --network testnet --send=no -- \
  balance_of --device_hash <hash>
```

Related: [Architecture](architecture.md) · [API reference](api-reference.md) · [Testing](testing.md)
