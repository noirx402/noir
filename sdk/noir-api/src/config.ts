import { readFileSync, existsSync } from 'node:fs'
import type { NoirAgentClientOptions } from '@noirx402/agent-sdk'
import type { ApiKeyRecord } from './keys.js'

export interface ServerConfig {
  port: number
  keys: ApiKeyRecord[]
  defaultRateLimit: number
  corsOrigins: string[]
  /**
   * NOIR_TRUST_PROXY_HOPS: proxies in front that append to X-Forwarded-For.
   * Only safe when the server is reachable through them alone and the count
   * is exact; otherwise clients choose their own rate-limit key (README).
   */
  trustProxyHops: number
  webhooksFile?: string
  allowInsecureWebhooks: boolean
  /** Run the payment-request relay (NOIR_RELAY=false turns it off). */
  relay: boolean
  /** Gaian QR payments; on when GAIAN_API_KEY and GAIAN_API_SECRET are set. */
  gaian?: { baseUrl: string; apiKey: string; secret: string; country?: string }
  client: NoirAgentClientOptions
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const keysFile = env.NOIR_API_KEYS_FILE ?? './keys.json'
  const keys: ApiKeyRecord[] = env.NOIR_API_KEYS
    ? JSON.parse(env.NOIR_API_KEYS)
    : existsSync(keysFile) ? JSON.parse(readFileSync(keysFile, 'utf8')) : []

  const contracts = [env.NOIR_DEVICE_REGISTRY, env.NOIR_AGENT_REGISTRY, env.NOIR_PAYMENT_ESCROW]
  const custom = contracts.some(Boolean)
  if (custom && !(contracts.every(Boolean) && env.NOIR_RPC_URL && env.NOIR_NETWORK_PASSPHRASE)) {
    throw new Error('Set NOIR_RPC_URL, NOIR_NETWORK_PASSPHRASE and all three NOIR_* contract IDs, or none of them')
  }

  return {
    port: Number(env.PORT ?? 8787),
    keys,
    defaultRateLimit: Number(env.NOIR_API_RATE_LIMIT ?? 120),
    corsOrigins: (env.NOIR_API_CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    trustProxyHops: Math.max(0, Math.min(5, Number.parseInt(env.NOIR_TRUST_PROXY_HOPS ?? '0', 10) || 0)),
    webhooksFile: env.NOIR_API_WEBHOOKS_FILE ?? './webhooks.json',
    allowInsecureWebhooks: env.NOIR_API_ALLOW_INSECURE_WEBHOOKS === 'true',
    relay: env.NOIR_RELAY !== 'false',
    gaian: gaianConfig(env, custom ? env.NOIR_NETWORK_PASSPHRASE! : 'Test SDF Network ; September 2015'),
    client: custom
      ? {
          network: {
            rpcUrl: env.NOIR_RPC_URL!,
            networkPassphrase: env.NOIR_NETWORK_PASSPHRASE!,
            contracts: { deviceRegistry: contracts[0]!, agentRegistry: contracts[1]!, paymentEscrow: contracts[2]! },
          },
        }
      : { rpcUrl: env.NOIR_RPC_URL },
  }
}

const GAIAN_SANDBOX = 'https://sandbox.gaian.network'

function gaianConfig(env: NodeJS.ProcessEnv, passphrase: string): ServerConfig['gaian'] {
  if (!env.GAIAN_API_KEY || !env.GAIAN_API_SECRET) return undefined
  const baseUrl = (env.GAIAN_BASE_URL ?? GAIAN_SANDBOX).replace(/\/$/, '')
  // Gaian's sandbox settles on Stellar Testnet and its production on mainnet: never cross them.
  const testnet = passphrase.startsWith('Test SDF')
  if (testnet !== (baseUrl === GAIAN_SANDBOX)) {
    throw new Error(`GAIAN_BASE_URL ${baseUrl} doesn't match the Stellar network (${testnet ? 'Testnet needs the Gaian sandbox' : 'mainnet needs Gaian production'})`)
  }
  return { baseUrl, apiKey: env.GAIAN_API_KEY, secret: env.GAIAN_API_SECRET, country: env.GAIAN_DEFAULT_COUNTRY || undefined }
}
