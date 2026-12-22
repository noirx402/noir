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
    deviceRegistry: 'CBL6535TKW3GAH7Z2PSBGJTBIJLPSNJ3ZEIWW4EZZ77YODTZKTR5NWQH',
    agentRegistry: 'CAVZY6LC7XKZHLJS5E53ZLUNFV3FBB6NKPO4WTP32U3RMLCHWO7REBOQ',
    paymentEscrow: 'CDGWVPYSBTTXPDLX667MGNVQGNEZHHLUKTLOIXWWOBOT5TUOFAMARH5S',
  },
}
