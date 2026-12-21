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
    deviceRegistry: 'CAGTCD6AFEOH3GIZCDLPJAJ2ZM3SYRXBL7T5NLN7ILXXK2GG626BMIUG',
    agentRegistry: 'CAPAUZPVXKYAKOVI5XJY6FOYKVKXA7SBTOIOQCKY6OIVJHNSMYWY2ZAY',
    paymentEscrow: 'CAEL4X5LNMY73AT7Z32VK7YEV6UOGDCLBPSXQVQVWBYE3LVL5X7WW54E',
  },
}
