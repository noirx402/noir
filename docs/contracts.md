# Smart Contract Reference

The three Soroban contracts in [`backend/contracts/`](../backend/contracts/). This page is the public interface reference: every function, argument, error code, event and storage key, taken from the Rust source. If this page and the source ever disagree, the source wins.

| Contract | Source | Tests | Testnet ID (2026-10-07 deploy) |
|----------|--------|-------|--------------------------------|
| `device_registry` | [`device_registry/src/lib.rs`](../backend/contracts/device_registry/src/lib.rs) | 10 | [`CBME4VDML4VINTQQ6RM2LHFTP2UBN4KQGJ5VVCABEOYKIKVCES77KZIY`](https://stellar.expert/explorer/testnet/contract/CBME4VDML4VINTQQ6RM2LHFTP2UBN4KQGJ5VVCABEOYKIKVCES77KZIY) |
| `agent_registry` | [`agent_registry/src/lib.rs`](../backend/contracts/agent_registry/src/lib.rs) | 21 | [`CB7CXTGSAI34JYY6TMVFBDFECYCQAXVDF6VVTNYHVX76JKCIWXRVOS2A`](https://stellar.expert/explorer/testnet/contract/CB7CXTGSAI34JYY6TMVFBDFECYCQAXVDF6VVTNYHVX76JKCIWXRVOS2A) |
| `payment_escrow` | [`payment_escrow/src/lib.rs`](../backend/contracts/payment_escrow/src/lib.rs) | 29 | [`CBXER6UN5LE74GJWLZZHHAK4O6BSSOVW3J6CKREHDCFWBAHQ32X7PJOI`](https://stellar.expert/explorer/testnet/contract/CBXER6UN5LE74GJWLZZHHAK4O6BSSOVW3J6CKREHDCFWBAHQ32X7PJOI) |

WASM hashes and deploy transactions: [`deploy-evidence/deploy-testnet-20261221T130728Z.md`](../deploy-evidence/deploy-testnet-20261221T130728Z.md).

> [!WARNING]
> **Live Testnet runs the daily-limit code.** Redeployed on 2026-12-21 ([deploy record](../deploy-evidence/deploy-testnet-20261221T130728Z.md)) with a new deployer account; the live [security matrix passed](../deploy-evidence/week4-security-matrix-20261221T131328Z.md) against these IDs, including the daily-limit cases (P7, N13, P8). `register_agent` takes 8 arguments. The 2026-10-24 IDs are retired: they take 6 and refuse the current app and SDK 0.4.0.

## Conventions

- **`device_hash: BytesN<32>`** is `SHA-256(tag UID string)`, computed off-chain (see [NFC hardware](nfc-hardware.md#how-a-tag-becomes-a-device_hash)). The raw UID never goes on-chain.
- **Amounts are `i128` in stroops** of the token contract (1 XLM = 10,000,000 stroops). Token arguments are Stellar Asset Contract (SAC) addresses; for native XLM on Testnet use `stellar contract id asset --asset native --network testnet`.
- **Auth.** Every state-changing call starts with `require_auth()` on the party whose consent it needs. The app never enforces authorization on its own.
- **Errors** reach clients as `Error(Contract, #N)`. The app maps them to user-facing text in [`frontend/src/domain/contractErrors.ts`](../frontend/src/domain/contractErrors.ts).
- **Storage.** All state is `persistent`. Pending merchant payments used to be `temporary` and could expire unclaimed; they are persistent since the Week 4 fixes.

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

enum DataKey { Admin, WalletDeviceCount(Address), WalletDeviceByIndex(Address, u32), Device(BytesN<32>) }
```

### Functions

| Function | Auth | Behaviour | Errors |
|----------|------|-----------|--------|
| `initialize(admin: Address)` | `admin` | Stores the admin once. | `AlreadyInitialized` |
| `register(wallet: Address, device_hash: BytesN<32>, agent: Address)` | `wallet` | Records `DeviceInfo { owner: wallet, agent, status: 0 }` and appends the hash to the wallet's index. Emits `register`. | `AlreadyRegistered` |
| `revoke(wallet: Address, device_hash: BytesN<32>)` | `wallet` | Deletes the device entry and compacts the wallet index, so the tag can be registered again. Emits `revoke`. | `DeviceNotFound`, `NotOwner` |
| `get_device(device_hash) -> DeviceInfo` | — | Read the full record. | `DeviceNotFound` |
| `get_owner(device_hash) -> Address` | — | Owner wallet. Used by `payment_escrow` for defund, sweep and the fund check. | `DeviceNotFound` |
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

### Events

| Topics | Data |
|--------|------|
| `("register", device_hash)` | `agent: Address` |
| `("revoke", device_hash)` | — |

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

Holds a pre-funded balance per device, authorizes in-policy payments with nonce replay protection, batch-settles to merchants, and returns funds to the owner. It calls the other two contracts through `contractimport!`, so they must be built first ([build order](deployment.md#1-build)).

### Types

```rust
pub struct Payment { pub device_hash: BytesN<32>, pub asset: Address, pub amount: i128, pub timestamp: u64 }

enum DataKey {
    Admin, AgentRegistry, DeviceRegistry,
    EscrowBalance(BytesN<32>),               // persistent
    EscrowToken(BytesN<32>),                 // persistent, token the balance is held in
    PendingIndex(Address),                   // persistent, per merchant
    PendingPayment((Address, u32)),          // persistent, per merchant + index
    AuthNonce((BytesN<32>, Address)),        // persistent, per device + agent
    PeriodSpend((BytesN<32>, Address)),      // persistent, per device + agent: { window_start, spent }
}
```

### Functions

| Function | Auth | Behaviour | Errors |
|----------|------|-----------|--------|
| `initialize(admin, agent_registry_id: Address, device_registry_id: Address)` | `admin` | Stores the admin and both registry IDs once. | `AlreadyInitialized` |
| `fund_escrow(token, wallet, device_hash, amount: i128)` | `wallet` | `amount > 0`; `device_registry.get_owner(device_hash)` must succeed; a funded escrow only takes more of the token it already holds. Transfers `amount` from `wallet` into the contract, credits the device balance, records the token. Emits `fund`. | `InvalidAmount`, `DeviceNotRegistered`, `InvalidAsset` |
| `authorize(agent, device_hash, merchant, asset, amount: i128, nonce: u64)` | `agent` | 1. `nonce > last_nonce(device, agent)` or `DuplicateAuth`; stores the nonce. 2. `merchant` is not the escrow contract or `InvalidRecipient`. 3. Device registered or `DeviceNotRegistered`. 4. `agent_registry.check_payment(...)` and the policy's `owner` is the device's current owner, or `AgentNotAuthorized`. 5. With a `period_cap`, the window resets once `now >= window_start + period_secs`, and `spent + amount <= period_cap` or `PeriodCapExceeded`. 6. `asset` is the escrow's token or `InvalidAsset`. 7. Balance `>= amount` or `InsufficientBalance`. Deducts the balance and records a pending `Payment` (with its asset) for `merchant`. Emits `authorize`. | `DuplicateAuth`, `InvalidRecipient`, `DeviceNotRegistered`, `AgentNotAuthorized`, `PeriodCapExceeded`, `InvalidAsset`, `InsufficientBalance` |
| `pay(agent, device_hash, recipient, asset, amount: i128, nonce: u64)` | `agent` | The same checks 1–7 as `authorize` (one shared routine, one nonce sequence, one daily window), then transfers `amount` of the card's token from the escrow to `recipient` in the same call: no pending payment, no `claim`. Any address can receive; one that can't hold the token (no trustline) makes the transfer fail and the whole call revert. Emits `pay`. | as `authorize` |
| `claim(token, merchant)` | `merchant` | Sums the pending payments for `merchant` made in `token`, clears them, and transfers the total in one token transfer. Payments in another token stay pending. Emits `claim`. | `NothingToClaim` |
| `defund_escrow(token, device_hash, amount: i128)` | device owner | Owner (resolved from `device_registry`) withdraws part of the balance, in the escrow's token. Emits `defund`. | `InvalidAmount`, `InvalidAsset`, `InsufficientBalance` |
| `sweep_on_revoke(token, device_hash, agent) -> i128` | device owner | Refuses while `agent_registry.is_auth(device_hash, agent)` is true. Otherwise transfers the **entire** balance (in the escrow's token) to the owner and returns it; returns `0` on an empty escrow. Emits `sweep` when it moves funds. | `AgentStillActive`, `InvalidAsset` |
| `escrow_token(device_hash) -> Option<Address>` | — | Token the device's escrow is held in, if it was ever funded. | — |
| `balance_of(device_hash) -> i128` | — | Current escrow balance. | — |
| `pending_balance(merchant) -> i128` | — | Sum of pending, unclaimed payments for `merchant`. | — |
| `period_remaining(device_hash, agent) -> (i128, u64, u64)` | — | What the agent can still pay in the current window, and the window's start and end. `-1` remaining when the policy has no period cap. | `AgentNotAuthorized` if no policy |

### Errors

| Code | Name | When |
|------|------|------|
| 1 | `AlreadyInitialized` | `initialize` called twice |
| 2 | `InsufficientBalance` | `authorize` or `defund_escrow` for more than the device balance |
| 3 | `AgentNotAuthorized` | `check_payment` failed: wrong or revoked agent, wrong asset, `amount <= 0`, over the cap, or expired |
| 4 | `NotDeviceOwner` | Registry ID missing (contract not initialized) |
| 5 | `NothingToClaim` | `claim` with no pending payments |
| 6 | `DuplicateAuth` | `authorize` nonce not strictly greater than the last one (replay) |
| 7 | `AgentStillActive` | `sweep_on_revoke` while the agent is still authorized |
| 8 | `DeviceNotRegistered` | `fund_escrow` or `authorize` for a device `device_registry` does not know (never registered or revoked) |
| 9 | `InvalidAsset` | Token differs from the one the device's escrow is held in |
| 10 | `InvalidRecipient` | `authorize` with the escrow contract as `merchant` |
| 11 | `InvalidAmount` | `fund_escrow` / `defund_escrow` with `amount <= 0` |
| 12 | `PeriodCapExceeded` | `authorize` past the policy's `period_cap` in the current window (daily limit) |

### Events

| Topics | Data |
|--------|------|
| `("fund", device_hash)` | `amount: i128` |
| `("authorize", device_hash, merchant)` | `amount: i128` |
| `("pay", device_hash, recipient)` | `amount: i128` |
| `("claim", merchant)` | `total: i128` |
| `("defund", device_hash)` | `amount: i128` |
| `("sweep", device_hash)` | `balance: i128` |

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
> Never call `device_registry.revoke` while the escrow balance is above zero. `defund_escrow` and `sweep_on_revoke` resolve the owner through `device_registry`, so revoking the device first strands the funds. The app's `x402.unlinkDevice` runs the safe order shown above.

## Direct payment: `pay` (added 2026-12-22)

`authorize` leaves a tap payment pending until the merchant calls `claim`. `pay` runs exactly the same checks and debit, then pays the recipient in the same transaction. The app uses `pay` and falls back to `authorize` + `claim` only on an escrow deployed before it existed (the missing function fails at simulation, before anything is signed, so the fallback can't pay twice).

There is no merchant registry: any address can receive. What bounds a payment is the owner-signed policy (per-payment cap, daily cap, expiry, token) and the escrow balance. On the owner's phone, auto-approve also needs a payee the owner approved by hand before, since the name in a payment request is typed by the requester.

Live on Testnet since the 2026-12-22 redeploy ([record](../deploy-evidence/deploy-testnet-20261222T000021Z.md)). Tests: `test_pay_*` in `payment_escrow/tests/integration.rs` (7); live rows P9 and N14a–c of the security matrix.

## Invoking with the Stellar CLI

```bash
# Read a policy (simulation only, no fee)
stellar contract invoke --id CB7CXTGSAI34JYY6TMVFBDFECYCQAXVDF6VVTNYHVX76JKCIWXRVOS2A \
  --source <identity> --network testnet --send=no -- \
  get_policy --device_hash <64-hex-char hash>

# Check whether a payment would pass (amount in stroops)
stellar contract invoke --id CB7CXTGSAI34JYY6TMVFBDFECYCQAXVDF6VVTNYHVX76JKCIWXRVOS2A \
  --source <identity> --network testnet --send=no -- \
  check_payment --device_hash <hash> --agent <G…> --asset <SAC C…> --amount 10000000

# Escrow balance
stellar contract invoke --id CBXER6UN5LE74GJWLZZHHAK4O6BSSOVW3J6CKREHDCFWBAHQ32X7PJOI \
  --source <identity> --network testnet --send=no -- \
  balance_of --device_hash <hash>
```

Related: [Architecture](architecture.md) · [API reference](api-reference.md) · [Testing](testing.md)
