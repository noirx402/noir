# Sprint 2 week 3: tag profiles and NTAG 424 DNA SUN on Testnet (20261229T084053Z)

Contracts: device_registry CBSEXG7OVANQGTA2GVJZBDZ7VTDNKVAN46UJZZT34IE655A24NAMAYEL, agent_registry CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG, payment_escrow CA2H2JZZSS3D4B74QZLF4K7AJZO5M42K22YBI66DPBOAYA62WHDHUY4R.
Owner GCSAXN6DQQF3G5QCAIWDFBVC5MPWN2U22P7V4Y5CQNBYCVWTIF4S5UA2, agent GACBGFJN27PEV52DSYJ7SHNA4TNGG3PEGNXZVPEAJUNDCEYYOCREFUHD, merchant GBLBYTT5BZ5SYJLHO4WOKRISCRLWIW2KXSTB7RSX3EPNCDZEKHLPOAJI.
Tap proofs are made with the SDK's makeSunMessage from AN10922-diversified keys (no physical tag in this run).

| Step | Transaction / result |
| --- | --- |
| NTAG213 registered with its profile |  get_profile → model 1, sun false; device e13f53b49ff2… |
| NTAG215 registered with its profile |  get_profile → model 2, sun false; device 2923b0773e9f… |
| NTAG216 registered with its profile |  get_profile → model 3, sun false; device cef6bbebc939… |
| NTAG424_DNA registered with its profile |  get_profile → model 4, sun false; device ee07bc0e4557… |
| SUN keys saved on the phone, set_profile(sun=true) on-chain, 2 XLM in the tap balance | [4bca6a2c4cfe…](https://stellar.expert/explorer/testnet/tx/4bca6a2c4cfe0994aaa1fc57726a282b498aae140aa6fdb99314193c15b38646) UID 04d130b8094ebb, last counter 1 |
| gateway refused a request with no tap proof (UID copied to a plain tag) |  sun_required |
| gateway accepted a fresh tap proof, then refused the same proof in a new request |  sun_replayed |
| genuine tap (counter 2) verified on the phone and paid 0.1 XLM via payment_escrow.pay | [f02147703057…](https://stellar.expert/explorer/testnet/tx/f021477030579cde1fbf785857133737e47fcf2ad6422f6786a1aa7e6dac6a96) |
| no proof (copied UID) refused on the phone |  This card needs its tap proof (NTAG 424), and none was sent |
| cloned card refused on the phone |  Tap proof didn’t verify |
| replayed tap refused on the phone |  Copied or replayed tap |
| out-of-order tap refused on the phone |  Copied or replayed tap |
| tampered MAC refused on the phone |  Tap proof didn’t verify |
