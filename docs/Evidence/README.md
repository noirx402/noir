# On-Chain Deployment Evidence — Testnet

Visual proof that the three Noir Wallet Soroban contracts are deployed,
initialized, and verifiable on Stellar testnet. These screenshots back the
contract IDs listed in the [root README](../../README.md#smart-contracts) and
the machine-readable record in
[`deploy-evidence/deploy-testnet-20261222T070907Z.md`](../../deploy-evidence/deploy-testnet-20261222T070907Z.md). The screenshots below were taken of earlier deployments; the IDs in the README are the current ones.

> **Why these IDs change:** each `./scripts/redeploy-contracts.sh` run deploys
> **fresh contract instances**, so every redeploy mints **new contract IDs** —
> it is a clean slate, not an in-place upgrade. The IDs below are from the
> latest run (2026-12-22, deployer `GBOTQMAL…S5AX`).
>
> Note: the explorer screenshot filenames below still show the 2026-10-01
> contract IDs (`CCSW6R7A…`, `CBP6KC6I…`, `CAHYPZNU…`) — they predate this
> redeploy and have not been retaken against the current IDs.

## Deployed contracts

| Contract | ID | Explorer |
|----------|----|----------|
| device_registry | `CBSEXG7OVANQGTA2GVJZBDZ7VTDNKVAN46UJZZT34IE655A24NAMAYEL` | [view](https://stellar.expert/explorer/testnet/contract/CBSEXG7OVANQGTA2GVJZBDZ7VTDNKVAN46UJZZT34IE655A24NAMAYEL) |
| agent_registry | `CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG` | [view](https://stellar.expert/explorer/testnet/contract/CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG) |
| payment_escrow | `CA2H2JZZSS3D4B74QZLF4K7AJZO5M42K22YBI66DPBOAYA62WHDHUY4R` | [view](https://stellar.expert/explorer/testnet/contract/CA2H2JZZSS3D4B74QZLF4K7AJZO5M42K22YBI66DPBOAYA62WHDHUY4R) |

### WASM SHA-256 hashes

The hash of each deployed WASM — recompute locally with `sha256sum` on the
release build and it must match, proving the on-chain code is exactly what's in
this repo.

| Contract | SHA-256 |
|----------|---------|
| device_registry.wasm | `259ddbb00bed1e1b9c70a898ad1329b7d6aacd8416faa0090c51cae212b6a220` |
| agent_registry.wasm | `e846ef8017e6ce1fcb8c909fa1c869ac46ee2cc06b81f0d798cff7c4658f7a75` |
| payment_escrow.wasm | `1c05ec21e5ee6907aec9405947d63d579cf339a19b44e5baf016075de87a573a` |

## Wallet create / import (Android)

Screenshots of import → wallet password → wallet → password lock on a release build:
[`wallet/README.md`](wallet/README.md). Live Testnet run of create/import, device +
agent registration, escrow fund/withdraw and unlink, with tx links:
`deploy-evidence/week2-testnet-flow-*.md`.

## Week 2 captures

[`week2-evidence/`](week2-evidence/): the Google Play beta release page, PR #13
(summary, testing checklist, commits), the three contracts on Stellar Expert, the
owner and agent wallets, and the agent top-up transaction.

## Explorer screenshots

### device_registry — `CCSW6R7A…`

Stellar Expert view of the deployed device registry: maps hardware device
hashes to the owner wallet and its authorized agent.

![device_registry on Stellar Expert](stellar.expert-explorer-testnet-contract-CCSW6R7ATZJNBGNQVX.png)

### agent_registry — `CBP6KC6I…`

The agent registry holding each device's constrained delegated-payment policy
(agent key, per-tap cap, allowed asset, expiry).

![agent_registry on Stellar Expert](stellar.expert-explorer-testnet-contract-CBP6KC6IFBQQHOGKVY.png)

### payment_escrow — `CAHYPZNU…`

The escrow contract that pre-funds a device, authorizes payments instantly
against the agent policy, and lets merchants batch-claim.

![payment_escrow on Stellar Expert](stellar.expert-explorer-testnet-contract-CAHYPZNULA67IALHHB.png)

## Deployment console output

The redeploy script's deploy + initialize output, showing the freshly minted
contract addresses.

![Deploy console output 1](contract_address1.png)
![Deploy console output 2](contract_address2.png)

## Test suite

All contract tests passing (positive and negative paths) prior to deployment.

![cargo test output 1](cargo_test1.png)
![cargo test output 2](cargo_test2.png)
