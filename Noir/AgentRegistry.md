---
tags: [contract, soroban]
---

# AgentRegistry

A [[Smart Contracts|Soroban contract]]. On-chain agent authorization per device — the wallet owner authorizes a signing key for tap-to-pay.

Source: `backend/contracts/agent_registry/src/lib.rs`

## Methods (real signatures — see [[_AI Build Guide - Contracts]])

- `initialize(admin: Address)` — set admin once (`admin.require_auth()`); panics `AlreadyInitialized`
- `initialize(admin, device_registry_id)` — since 2026-10-21 (ownership checks)
- `register_agent(wallet, device_hash, agent, max_amount: i128, asset: Address, expires_at: u64, period_secs: u64, period_cap: i128)` — `wallet.require_auth()`; `NotOwner = 5` unless `wallet` owns the device in [[DeviceRegistry]]; stores a **constrained `AgentPolicy`** (with `owner = wallet`); panics `AlreadyRegistered` if `wallet`'s own policy exists (a previous owner's stale policy is replaced) (rotate via `revoke_agent` first), `InvalidPolicy` if `max_amount < 0`, a non-zero `expires_at` is already in the past, `period_cap < 0`, `period_cap > 0` with `period_secs == 0`, or `max_amount > period_cap` when both are set (daily limit, added 2026-12-21; [[PaymentEscrow]] enforces it)
- `revoke_agent(wallet, device_hash)` — `wallet.require_auth()`; panics `AgentNotFound` if none, `NotOwner` unless `wallet` granted the policy
- `get_agent(device_hash) -> Address` — derives from policy; panics `AgentNotFound`
- `get_policy(device_hash) -> AgentPolicy` — full policy readback; panics `AgentNotFound`
- `is_auth(device_hash, agent) -> bool` — agent match **AND not expired**
- `check_payment(device_hash, agent, asset, amount) -> bool` — **the single enforcement predicate [[PaymentEscrow]] calls**: agent match + asset match + `amount>0` + within cap (`max_amount==0` = uncapped) + not expired

`AgentPolicy { owner: Address, agent: Address, max_amount: i128, asset: Address, expires_at: u64, period_secs: u64, period_cap: i128 }`.
- `max_amount == 0` → uncapped single-payment amount
- `expires_at == 0` → never expires; otherwise an **absolute ledger timestamp**

Storage: `AgentMap(device_hash) -> AgentPolicy`. Errors: `AlreadyInitialized=1, AgentNotFound=2, AlreadyRegistered=3, InvalidPolicy=4`.

## Relationships

- [[PaymentEscrow]] calls `check_payment` to enforce the full policy on every `authorize` (and `is_auth` as the sweep-on-revoke guard)
- [[Flow - Device Provisioning]] calls `register_agent` with the owner's chosen limit/asset/expiry
- Linked from [[x402]] agent domain logic on [[Frontend]]

## Deployed IDs

- testnet: `CB7CXTGSAI34JYY6TMVFBDFECYCQAXVDF6VVTNYHVX76JKCIWXRVOS2A`
- mainnet: `CDE2Q22BNKHLRNHUXHNL4TYRN5YPCOCO2XD53MAVYG7K2C4KZ2T6NI5T`
