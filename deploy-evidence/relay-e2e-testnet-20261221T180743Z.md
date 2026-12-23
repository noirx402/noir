# Payment relay, end to end on Testnet (live gateway)

- **Date (UTC):** 20261221T180743Z
- **Contracts:** device_registry `CAGTCD6AFEOH3GIZCDLPJAJ2ZM3SYRXBL7T5NLN7ILXXK2GG626BMIUG`, agent_registry `CAPAUZPVXKYAKOVI5XJY6FOYKVKXA7SBTOIOQCKY6OIVJHNSMYWY2ZAY`, payment_escrow `CAEL4X5LNMY73AT7Z32VK7YEV6UOGDCLBPSXQVQVWBYE3LVL5X7WW54E`
- **Gateway:** Noir's hosted `sdk/noir-api` (built from `instaward-development` @ `876e46a`)
- **Owner:** `GC3XNOQFUQYA4HY6KTHAITBNIOGORYMYXGMNP6YGW7WNP54PD2OXQ74N` · **Merchant:** `GAHSIB435HUMPKYLCFZERRLWNWOLRXPC75W3YVAN7DCOYY2TRNPSVA3E`
- **Card policy:** 5 XLM per tap, 10 XLM a day, 10 XLM in escrow

**Result: 12 passed, 0 failed**

| # | Step | Result |
|---|------|--------|
| 1 | Merchant posts a signed 2 XLM request | ✅ 200 |
| 2 | Same request posted again | ✅ refused: `request_replayed` |
| 3 | Amount changed after signing | ✅ refused: `request_bad_signature` |
| 4 | A stranger lists the card's requests | ✅ refused: 403 |
| 5 | Owner's phone (card agent key) finds the request | ✅ 200 |
| 6 | Phone checks the merchant's signature itself | ✅ |
| 7 | Agent signs `payment_escrow.authorize` 2 XLM | ✅ [`e788239fd5f1…`](https://stellar.expert/explorer/testnet/tx/e788239fd5f11e25ab58319460e31d667e2acc4bdcc48e5eb34025f044318288) |
| 8 | Phone reports "paid" with the tx hash | ✅ 200 |
| 9 | A stranger answers the request | ✅ refused: 403 |
| 10 | Merchant sees `paid` and the tx hash | ✅ |
| 11 | Merchant claims | ✅ +1.9990 XLM (2 XLM less the network fee) |
| 12 | A 6 XLM tap (limit 5) | ✅ refused on-chain |

The gateway only carried the request and the answer: the merchant signed the request, the card's agent key signed the payment, and the merchant signed the claim.

Same day, other live runs: security matrix 16/16, app Week 2 flow 5/5, SDK Testnet 5/5, extension Testnet 2/2 (card lifecycle; charge, pay by card, merchant claims).
