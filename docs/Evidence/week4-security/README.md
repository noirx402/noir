# Week 4 security redeploy: explorer captures

> [!NOTE]
> These captures are of the 2026-10-24 deployment, since retired. The current contracts (redeployed 2026-12-21 with a new deployer) are listed in the [root README](../../README.md#smart-contracts), with their record in [`deploy-evidence/deploy-testnet-20261221T130728Z.md`](../../deploy-evidence/deploy-testnet-20261221T130728Z.md).

Full-page StellarExpert captures, taken 2026-10-24 in Chrome DevTools right after the redeploy and the live security matrix run. Each page shows the contract's WASM hash, creator (admin `GA33…4RDP`), the create and `initialize` transactions, and the matrix transactions that followed.

| Contract | ID | Capture |
|----------|----|---------|
| device_registry | `CAC4KOLHDLDYDWBOKXNKRN5KVHO56PLOIFXDLTBUWGVN6GVDEB7FQHU5` | [01-device-registry-CAC4KOLH.png](01-device-registry-CAC4KOLH.png) |
| agent_registry | `CCMZDSPTLX7IIJWCYEUM5DJUHOSOYSTHGK777S2TXZWEMC5ZZGPJ3EBV` | [02-agent-registry-CCMZDSPT.png](02-agent-registry-CCMZDSPT.png) |
| payment_escrow | `CC7EAW5FNJEDBS7THM5IT6XIOHO4AOYMLXT3KSZ3HWUIKEACTW7E5BFS` | [03-payment-escrow-CC7EAW5F.png](03-payment-escrow-CC7EAW5F.png) |

Deploy record: [`deploy-testnet-20261024T131024Z.md`](../../../deploy-evidence/deploy-testnet-20261024T131024Z.md) · matrix report: [`week4-security-matrix-20261024T131458Z.md`](../../../deploy-evidence/week4-security-matrix-20261024T131458Z.md)
