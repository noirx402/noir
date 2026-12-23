# Tokens on Testnet: swaps and transfers (app code)

- **Date (UTC):** 20261222T073208Z
- **USDC:** Circle Testnet `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
- **USDT:** a test token from a throwaway issuer (Tether issues no Testnet USDT on Stellar); same asset type, same code path

| # | Step | Transaction |
|---|------|-------------|
| 1 | four wallets funded by Friendbot — alice GCRXJD33DLLYVXFMCXPHBUW2LHFIRXNE47PPGJS3TBF66P7PILSBM2HP, bob GDOVMZPTVCEOW3IUV5Z47SP57GKTXE2MAAUWZ4ZXDVQKFJ44DF75FUVU |  |
| 2 | swap 50 XLM → USDC — quoted 107.5377386, min 107.0000499 | [`1d4623754ffa…`](https://stellar.expert/explorer/testnet/tx/1d4623754ffad4c5bacc1dc4ad685d8c4fe7061ec7a48a8f04ffc6f703b52d1c) |
| 3 | alice holds USDC — 107.5377386 |  |
| 4 | swap demanding 2× the quote refused by the network — The price moved past your slippage limit. Get a new quote and try again. |  |
| 5 | swap 1 USDC → XLM — quoted 98.0811502 XLM | [`418fdc5ca623…`](https://stellar.expert/explorer/testnet/tx/418fdc5ca6232d2776d7558f7d19e6521381eb80a67d2f0547217042f1f217a5) |
| 6 | EURC quote for 10 XLM — 0.0000012 EURC |  |
| 7 | alice adds USDT (test issuer) | [`fcfd1a4b7551…`](https://stellar.expert/explorer/testnet/tx/fcfd1a4b7551726ee5fde0722f965db97ab5aca9dad7c1c5de43b9f7d93806fd) |
| 8 | issuer sends alice 100 USDT | [`8e2f2a80f423…`](https://stellar.expert/explorer/testnet/tx/8e2f2a80f423ad9f9257b84d30f85d7725b60e2fdfc40e5aa5d0c04ace045409) |
| 9 | bob adds USDC | [`25d05797c114…`](https://stellar.expert/explorer/testnet/tx/25d05797c114071e61aa98798193b647c8f5117e077eb4140a5ac451b30e7549) |
| 10 | bob adds USDT | [`c73cb648612d…`](https://stellar.expert/explorer/testnet/tx/c73cb648612d783e1a487f525d5497b6e47cc471a78208bcc17348b3c0a63921) |
| 11 | alice sends bob 3 XLM | [`f64c41719210…`](https://stellar.expert/explorer/testnet/tx/f64c417192109869659c8d682cfb56a75f59d3ecf374e948c5b47bc9ae882991) |
| 12 | alice sends bob 2.5 USDC (memo) | [`505db0dd8a8a…`](https://stellar.expert/explorer/testnet/tx/505db0dd8a8a179af0c6cd48c2217dc4206612384449d0b7860c7e2f2f3a820d) |
| 13 | alice sends bob 25 USDT | [`50c4b410bd4e…`](https://stellar.expert/explorer/testnet/tx/50c4b410bd4e979341391517966f68e0e0f11bdb9d9831c861a3c49bcc431072) |
| 14 | USDC to a wallet without a USDC trustline refused — The recipient hasn’t added this token yet. Ask them to add it first. |  |
