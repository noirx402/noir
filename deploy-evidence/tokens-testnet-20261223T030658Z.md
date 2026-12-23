# Tokens on Testnet: swaps and transfers (app code)

- **Date (UTC):** 20261223T030658Z
- **USDC:** Circle Testnet `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
- **USDT:** a test token from a throwaway issuer (Tether issues no Testnet USDT on Stellar); same asset type, same code path

| # | Step | Transaction |
|---|------|-------------|
| 1 | four wallets funded by Friendbot — alice GBT32MX6MYQAVEMXIJFRQPVHYV7BWYKOXCUX5B7W6VUSHVDN3MCRQER3, bob GBQ74IGHWFUY4K22FZBKPWVYD5ABKGV2GOVJEMFYP3DHACLD6P3HFOT3 |  |
| 2 | swap 50 XLM → USDC — quoted 105.8409729, min 105.311768 | [`21caee919362…`](https://stellar.expert/explorer/testnet/tx/21caee919362c393a75930189e80197e92a77ecc299655f6186b9f8b4a967011) |
| 3 | alice holds USDC — 105.8409729 |  |
| 4 | swap demanding 2× the quote refused by the network — The price moved past your slippage limit. Get a new quote and try again. |  |
| 5 | swap 1 USDC → XLM — quoted 9.0472822 XLM | [`e6c509a57f82…`](https://stellar.expert/explorer/testnet/tx/e6c509a57f82394651a2880e248d901e1a9975f6e1d9ab4e4ef8feced4a89f0c) |
| 6 | EURC quote for 10 XLM — 0.0000011 EURC |  |
| 7 | alice adds USDT (test issuer) | [`1de9bbe5299b…`](https://stellar.expert/explorer/testnet/tx/1de9bbe5299b408914290d15f5bfafee8c94a9e2c7056d24dc354114e56da9d5) |
| 8 | issuer sends alice 100 USDT | [`7f12fc695b78…`](https://stellar.expert/explorer/testnet/tx/7f12fc695b78b50bad06cec22fe0507315bda76ebeb27a0f64e1481e264621a4) |
| 9 | bob adds USDC | [`9f00f6115e7d…`](https://stellar.expert/explorer/testnet/tx/9f00f6115e7d1dd4338b499e1629845685498686b552fee83181f8c5e8c202f8) |
| 10 | bob adds USDT | [`3aaa5c1d6ef0…`](https://stellar.expert/explorer/testnet/tx/3aaa5c1d6ef010ee700cb2a524533c1b5f3b0b251a1085186b8ecabb985fd61b) |
| 11 | alice sends bob 3 XLM | [`fd464ab91a4b…`](https://stellar.expert/explorer/testnet/tx/fd464ab91a4b7fc8cf0adf43a9b725b105c14e6e369dad2a198e43e953eb7315) |
| 12 | alice sends bob 2.5 USDC (memo) | [`efb1150479cc…`](https://stellar.expert/explorer/testnet/tx/efb1150479cc79901e38d081d35374279d1dfbf7cc6443ff968efc5c7a2a25b7) |
| 13 | alice sends bob 25 USDT | [`d63621de749b…`](https://stellar.expert/explorer/testnet/tx/d63621de749ba7ae48cfeaefd77f58acd6b9e8fc9e4063c30b33cab830405266) |
| 14 | USDC to a wallet without a USDC trustline refused — The recipient hasn’t added this token yet. Ask them to add it first. |  |
