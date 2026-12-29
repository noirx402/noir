import { Networks } from '@stellar/stellar-sdk'

export interface NoirContracts {
  deviceRegistry: string
  agentRegistry: string
  paymentEscrow: string
}

export interface NoirNetworkConfig {
  rpcUrl: string
  networkPassphrase: string
  contracts: NoirContracts
}

/**
 * Noir's public Testnet deployment. Each redeploy mints new IDs; keep these in
 * step with deploy-evidence/ and frontend/.env (see Noir/_Redeploy Contracts.md).
 */
export const TESTNET: NoirNetworkConfig = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: Networks.TESTNET,
  contracts: {
    deviceRegistry: 'CBSEXG7OVANQGTA2GVJZBDZ7VTDNKVAN46UJZZT34IE655A24NAMAYEL',
    agentRegistry: 'CDBJUSCATYVGC7EWFRUGLYDTJYGZIRJFDFL7RRRLO4CLQ3A6YN4MPAHG',
    paymentEscrow: 'CA2H2JZZSS3D4B74QZLF4K7AJZO5M42K22YBI66DPBOAYA62WHDHUY4R',
  },
}
