@AGENTS.md

# Noir Wallet — project memory

Read this instead of re-reading the Obsidian vault (`Noir/*.md`) — it's the condensed version.
If you need more depth than this file, read the specific Obsidian note by name, not the whole vault.

## What this is

Open-source reference implementation for the **Stellar Community Fund Instaward** grant
(30 days, capped $5,000, paid in XLM). Shows how to wire NFC device registration +
constrained delegated payment authorization + an x402 tap-to-pay flow on **Stellar
Testnet** using Soroban contracts. Not a consumer wallet competitor. MIT license.

Full binding contract: `Noir/_SCF Instaward - Deliverables & Constraints.md`.
Full vision/scope: `Noir/_Context - What We Are Building.md`.

In scope: Android, one NTAG213 tag, Testnet, 3 contracts, one x402 flow, docs+tests+MIT.
Out of scope: Mainnet, iOS, other NFC hardware, fiat ramp, multisig, multi-chain, audits.

## Workflow rules (binding — read before committing)

- Work happens on `instaward-development` → PR into `instaward` → PR into `main`.
  Never push straight to `main`.
- **Always commit after making changes** (user rule, 2026-10-09) — once the change
  is done and tests/`tsc` pass, commit it on `instaward-development`. Stage only the
  files that change touched (never sweep in unrelated dirty files like `landing/`,
  `promo/` or `.graphify/`). Conventional-commit subject + a body that details what
  changed and why. Committing is not pushing and not a PR — push/PR only when asked.
- **Every commit carries these co-authors** (only people who contribute to the repo):
  ```
  Co-Authored-By: Johnrick Rabara <jrabara101@gmail.com>
  Co-Authored-By: Jefferson Tuparan <jeffersontuparanst@gmail.com>
  ```
- Keep commits scoped: one logical change per commit, mapped where possible to the
  week's Expected Output in `Noir/_SCF Instaward - Deliverables & Constraints.md`.

## Architecture

- **On-chain** (`backend/contracts/`, Soroban/Rust): `device_registry`, `agent_registry`,
  `payment_escrow`. Full function-level reference: `Noir/_AI Build Guide - Contracts.md`
  (source-accurate as of 2026-10-02 — trust the Rust first, this note second).
- **App** (`frontend/`, React Native/Expo/TS): wallet, NFC provisioning, SHA-256 hashing,
  Stellar SDK, x402 orchestration. See `frontend/AGENTS.md` for stellar-sdk v16 gotchas
  (XDR serialization bug, missing sorobanAuth, axios transport).
- **Backend** (`backend/`, Rust Axum): API + PDAX fiat bridge — supporting, out of
  Instaward scope, currently parked.

Call order: `device_registry.register` → `agent_registry.register_agent` (constrained
policy: max_amount/asset/expiry) → `payment_escrow.fund_escrow` → tap →
`payment_escrow.authorize` → `payment_escrow.claim`. Revoke → `sweep_on_revoke` returns
device's full escrow balance to owner.

Build order matters: `agent_registry` + `device_registry` WASM before `payment_escrow`
(it `contractimport!`s them). See `Noir/_Redeploy Contracts.md` for the redeploy runbook.

## Current state (as of 2026-12-22)

- **Deployed Testnet Contract IDs** (current — matches `frontend/.env`):
  - device_registry: `CBME4VDML4VINTQQ6RM2LHFTP2UBN4KQGJ5VVCABEOYKIKVCES77KZIY`
  - agent_registry: `CB7CXTGSAI34JYY6TMVFBDFECYCQAXVDF6VVTNYHVX76JKCIWXRVOS2A`
  - payment_escrow: `CBXER6UN5LE74GJWLZZHHAK4O6BSSOVW3J6CKREHDCFWBAHQ32X7PJOI`
  - Evidence: `deploy-evidence/deploy-testnet-20261222T000021Z.md` (redeployed
    2026-12-22 with `payment_escrow.pay`; WASM SHA-256 hashes listed there). **New deployer/admin**
    `GBOTQMALHWAQ3TLPHPZRJG4WMBTPNKINQRY4BK2MTS4UMBHNDXJPS5AX` (local identity `deployer`; the same
    key is the GitHub secret `STELLAR_DEPLOYER_SECRET`). The old deployer key was lost.
    Older screenshots: `docs/Evidence/week4-security/`.
  - **Every redeploy mints brand-new IDs** (clean slate, not an upgrade). After any
    redeploy, grep the repo for the old IDs and propagate the new ones everywhere
    (README, `frontend/.env` + `.env.example`, `docs/stellar-development-guide.md`,
    `docs/Evidence/README.md`, `Noir/DeviceRegistry.md`/`AgentRegistry.md`/`PaymentEscrow.md`,
    `landing/lib/site.ts`, `sdk/agent-sdk/src/networks.ts`,
    PROGRESS.md). `scripts/redeploy-contracts.sh UPDATE_ENV=1` auto-patches `frontend/.env`
    only — the docs above are manual.
- Contract tests: 77 passing, 0 failed (`cargo test` from `backend/`, device 10 + agent 26 + escrow 41).
  **`payment_escrow.pay` live since the 2026-12-22 redeploy**: same checks as `authorize`, pays the
  recipient directly (no claim). New cards hold USDC by default (XLM optional); default limits
  USDC 100/payment + 500/day, XLM 250 + 1,000 (`CARD_LIMITS` in `frontend/src/domain/x402.ts`).
  **Daily limit live since the 2026-12-21 redeploy** — `register_agent` takes 8 args
  (`period_secs`, `period_cap`), escrow error `PeriodCapExceeded = 12`, read `period_remaining`.
  Week 4 security fixes (2026-10-21) are live too.
  Local `cargo test` needs `--target aarch64-apple-darwin` (backend/.cargo/config.toml pins the CI Linux target).
  The redeploy/propagate scripts need bash 4+ (`/opt/homebrew/bin/bash`). **Breaking:**
  `agent_registry.initialize(admin, device_registry_id)`. Details: `docs/contracts.md#week-4-security-fixes`.
- Live security matrix: `cd sdk/agent-sdk && npm run test:security-matrix` (override IDs with
  `NOIR_DEVICE_REGISTRY`/`NOIR_AGENT_REGISTRY`/`NOIR_PAYMENT_ESCROW`; required). **PASS** on 2026-12-21
  (`deploy-evidence/week4-security-matrix-20261221T131328Z.md`, 16/16 incl. daily limit).
- Frontend: `tsc --noEmit` clean, Vitest 402/402 passing (as of 2026-12-22). SDK 37 unit, gateway 25
  (gateway needs `npm run setup` first — it depends on the built SDK).
  `npm run test:testnet` (opt-in, live Testnet) runs the Week 2 path through the app's own
  `x402` code and writes tx evidence to `deploy-evidence/week2-testnet-flow-*.md` — passing.
- Non-custodial review (2026-12-21): payment-request relay (`sdk/noir-api` `/v1/relay/*`, holds no keys;
  app `services/paymentRelay.ts` + `ownerRelay.ts`), auto-approve per card, Freeze/Unfreeze, payment
  alerts, NTAG 424 SUN check (`sdk/agent-sdk/src/sun.ts`). Docs: `docs/custody.md`, `docs/nfc-hardware.md`.
  SDK 0.4.0 is not on npm yet: `frontend` installs `^0.3.0`, so its CI needs the publish first.
- App lock: wallet password is the default unlock; phone unlock is an opt-in toggle
  (`security.deviceUnlockEnabled`, `services/appLock.ts`). No app PIN (`pinLock.ts` is gone).
- **Play Store target:** contract IDs for EAS builds live in `frontend/eas.json`
  (`base` profile) because `frontend/.env` is gitignored — update them there too on
  redeploy. Secrets go in `eas env`, never in eas.json. `app.json` blocks unused
  permissions and sets `allowBackup: false`; keep it that way.
- CI: `contracts.yml` and `frontend.yml` both green on Instaward branches; `sdk.yml` added 2026-10-21. WASM hash
  cross-machine check is informational only (soroban embeds the build host's absolute
  path in the binary, so hashes legitimately differ CI vs local — not a bug).

### Deliverables status — see `PROGRESS.md` for the full weekly checklist

| # | Deliverable | Status |
|---|-------------|--------|
| 1 | Soroban contracts (device/agent/escrow registry) | ✅ Daily limit + Week 4 fixes live; redeployed 2026-12-21, security matrix PASS |
| 2 | React Native wallet (Android) | 🟡 register+associate+auth working on Testnet; agent-policy UI, escrow fund/withdraw, safe unlink wired + unit-tested (2026-10-07), Testnet + on-device run pending |
| 3 | Docs & MIT release | 🟡 architecture.md, AI build guide, dev guide, evidence pack started; not finalized |

### Open items (don't re-derive these — just pick up here)

- **Week 4 next steps** are in `docs/evidence-package.md#5-remaining-steps-maintainer-needs-testnet-access-and-a-phone`:
  redeploy ✅ → security matrix ✅ → propagate IDs ✅ → `npm run test:testnet` ✅ (all 2026-10-24)
  → build/publish APK with the new IDs → demo video re-shoot → tag release.
- Week 1–2 Testnet/evidence gaps closed 2026-10-09 (deploy tx hashes, wallet create/import
  screenshots in `docs/Evidence/wallet/`, Week 2 live run). The Android emulator image does
  not trust `*.stellar.org`'s Sectigo chain — use Node or hardware for anything networked.
- NTAG213 provisioning flow still needs on-device testing (NFC write timeout,
  ownership screens, scan animation, taller policy signature sheet).
- Escrow invariant: never call `device_registry.revoke` while escrow > 0 — it
  strands funds. Use `x402.unlinkDevice` (see `Noir/Flow - Escrow Payment.md`).
- `authorize` (tap-to-pay) is Week 3.
- Week 3 (full x402 flow + security test matrix) and Week 4 (final release + evidence
  package + demo video) not started.

## Where to look for more (don't blanket-read the vault)

- `Noir/_AI Build Guide - Contracts.md` — exact function signatures/errors/events for
  all 3 contracts, negative-path list, extension checklist.
- `Noir/_Redeploy Contracts.md` — manual redeploy runbook.
- `Noir/Flow - *.md` — step-by-step flow docs (provisioning, escrow payment, tap-to-pay,
  fiat cash-out).
- `Noir/Session - *.md` — dated session logs if you need the history behind a decision.
- `docs/stellar-development-guide.md` — SDK/auth/events/build/deploy/testing walkthrough.
- `docs/architecture.md` — Mermaid diagrams.
