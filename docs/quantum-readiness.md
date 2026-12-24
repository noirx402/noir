# Quantum readiness

Where Noir stands against a future quantum computer, what already works with
post-quantum wallets, and what waits for Stellar's protocol. Status as of
2026-12-24, checked against Protocol 30 (CAP-87) and SDF's
[Quantum readiness on Stellar](https://stellar.org/quantum-readiness) page.
Stage dates are SDF's plans and they move: check that page before quoting one.

## The short version

| Part of Noir | Signs with | Quantum-safe today? |
|---|---|---|
| The three contracts (`device_registry`, `agent_registry`, `payment_escrow`) | Nothing: they only call `require_auth` | **Compatible.** A post-quantum contract account can own cards, be an agent or be a merchant with no contract change |
| Send from the app | The wallet's Ed25519 key | Can **pay** post-quantum wallets (`C...`) since 2026-12-24 |
| The user's wallet (`G...`) | Ed25519 (SEP-5 phrase) | **No.** Waits for Stellar's Stage 2 (planned Q1 2027) |
| Agent keys, one per card (`G...`) | Ed25519 (SEP-5 phrase) | **No.** Same as the wallet |
| Merchant payment requests, Gaian sign-in | Ed25519 signatures over app data | **No.** Move with the wallet keys |
| NTAG 424 SUN tap check | AES-128 CMAC (symmetric) | Not broken by Shor's algorithm. Grover's algorithm halves its strength, which is acceptable for a per-tap freshness check |
| Deployer / admin key | Ed25519 | **No.** Only initializes contracts; holds no user funds |

Nobody has broken Ed25519, and no existing quantum computer can. A large
enough one could recover an Ed25519 private key from its public key, and a
`G...` address *is* the public key. So the exposure exists from the moment an
account is created, not from its first payment.

## What Stellar offers now

- **Stage 1 (live since Protocol 30, Nov 2026):** contracts can verify ML-DSA
  (FIPS 204) signatures (`ml_dsa_44_verify`, `ml_dsa_65_verify`,
  `ml_dsa_87_verify`). A contract account (`C...`) can therefore require a
  post-quantum signature in its `__check_auth`. Crossmint, Nido and Manatee
  wallets do this already.
- **Stage 2 (planned Q1 2027, no CAP yet):** post-quantum signers on classic
  `G...` accounts, added with `set_options`. Same address, same balance.
- **Stage 3 (ready by Q2 2027):** the option to retire Ed25519 for new
  authorizations, with a recovery path for accounts that never migrated.

## What Noir already does

**Contracts: compatible, with evidence.** None of the three contracts verifies
a signature itself (no `ed25519_verify`, no `secp256r1_verify`); every check is
`require_auth`, which hands the decision to the account. For a contract account
that is its own `__check_auth`, so an ML-DSA wallet works unchanged as a card
owner, agent or merchant. All 88 contract tests already use contract-type
addresses: `soroban-sdk`'s `Address::generate` only makes `C...` addresses.

**Send pays smart wallets.** A classic Payment can't reach a contract account,
so Send now pays `C...` addresses through the token's Stellar Asset Contract
(`transfer(from, to, amount)`). The Send screen:

- accepts a `G...` or `C...` address and labels a `C...` one "Smart wallet";
- quotes the real network fee by simulating the transfer (about 0.012 XLM on
  Testnet, against 0.00001 XLM for a classic payment), budgeting 0.05 XLM until
  the quote arrives;
- sends no memo, because contract accounts don't read memos, and refuses a
  payment request that requires one.

Only Noir's own account authorizes this transfer (it is the transaction
source), so the recipient's `__check_auth` never runs and the first simulation
already covers the full cost. Live run:
`deploy-evidence/contract-account-testnet-20261224T014930Z.md`
(`cd frontend && npm run test:testnet`). Unit tests:
`frontend/tests/49-contract-recipient.test.ts`.

The Chrome extension's Send does the same (Testnet; on Mainnet it says the
smart-wallet path is Testnet-only for now, because the extension's Soroban RPC
is Testnet). History labels a token `transfer` as "Sent"/"Received" instead of
"Contract payment", so a smart wallet paid with Send shows in "Recent", while
Noir's own contract calls (card funding, claims) never do.

Not changed on purpose: token issuers, the Gaian sign-in and merchant payment
requests stay `G...`-only, because they are Ed25519 keys by design.

## What is not quantum-safe, and why we wait

The wallet and every agent key are `G...` accounts. Moving them to post-quantum
today would mean turning each wallet into a contract account with an ML-DSA
signer: a new `C...` address for every user, a new place to keep ML-DSA keys
(about 4 KB per key pair, no SEP-5 derivation for ML-DSA yet), recovery that
must not let the old key alone replace the ML-DSA key, and fees several times
higher per authorization. Stage 2 gives the same protection on the existing
address in about a quarter, so Noir's plan is to wait for it and be ready:

1. **When the Stage 2 CAP lands:** add an ML-DSA signer to the wallet with
   `set_options`, weight it, and only after a test payment set the Ed25519
   weight to zero, in separate transactions. Never remove the last signer that
   can manage the account in the same transaction that adds the new one.
2. **Agent keys:** the same swap per card. The agent's on-chain policy
   (per-payment cap, daily limit, asset, expiry) already limits what a stolen
   agent key can spend.
3. **Merchant requests and the Gaian sign-in:** accept the new signature type
   next to Ed25519, then retire Ed25519.
4. **Backup:** document how the ML-DSA seed is backed up next to the recovery
   phrase before any of this ships.

A user who needs protection before Stage 2 can hold funds in a post-quantum
smart wallet today, and Noir can pay into it.

## Rules we follow (and any future ML-DSA work must)

- An "either key" rule protects nothing: an account that accepts the old key
  *or* the ML-DSA key can be taken with the old key. Require ML-DSA, or both.
  That includes admin, upgrade and recovery paths.
- Pick one ML-DSA context string and write it down next to the key format.
  There is no Stellar-wide standard yet.
- After signing an authorization that runs `__check_auth`, simulate again
  before submitting: the first simulation leaves out the ML-DSA verification.
- Use at least ML-DSA-65, and keep the parameter set changeable.
- Don't present Groth16/BN254 or BLS12-381 proofs as post-quantum. Noir uses
  none today.

## Sources

- SDF: [Quantum readiness on Stellar](https://stellar.org/quantum-readiness),
  [Introducing the Quantum Preparedness Plan](https://stellar.org/blog/foundation-news/introducing-the-quantum-preparedness-plan)
- [CAP-87](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0087.md),
  [FIPS 204](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf)
- Stellar docs: [Quantum Readiness](https://developers.stellar.org/docs/build/quantum-readiness)
- Stellar's agent skill `stellar-post-quantum`
  ([stellar/stellar-dev-skill](https://github.com/stellar/stellar-dev-skill/tree/main/skills/stellar-post-quantum), Apache-2.0),
  which this review followed
