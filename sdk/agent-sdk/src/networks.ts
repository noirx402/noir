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
    deviceRegistry: 'CBME4VDML4VINTQQ6RM2LHFTP2UBN4KQGJ5VVCABEOYKIKVCES77KZIY',
    agentRegistry: 'CB7CXTGSAI34JYY6TMVFBDFECYCQAXVDF6VVTNYHVX76JKCIWXRVOS2A',
    paymentEscrow: 'CBXER6UN5LE74GJWLZZHHAK4O6BSSOVW3J6CKREHDCFWBAHQ32X7PJOI',
  },
}
