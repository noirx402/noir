import { createServer } from 'node:http'
import { NoirAgentClient } from '@noirx402/agent-sdk'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { KeyStore } from './keys.js'
import { RateLimiter } from './ratelimit.js'
import { WebhookHub } from './webhooks.js'
import { PaymentRelay } from './relay.js'
import { GaianClient } from './gaian.js'
import { GaianBridge } from './gaianRoutes.js'

const cfg = loadConfig()
const keys = new KeyStore(cfg.keys)
if (keys.size === 0) console.warn('noir-api: no API keys configured; every request will get 401. Run `npm run keygen`.')

const client = new NoirAgentClient(cfg.client)
const log = (msg: string) => console.log(`[noir-api] ${msg}`)
const hub = new WebhookHub(client, { file: cfg.webhooksFile, log, allowPrivate: cfg.allowInsecureWebhooks })
hub.start()

const server = createServer(createApp({
  client, keys, hub,
  limiter: new RateLimiter(),
  defaultRateLimit: cfg.defaultRateLimit,
  corsOrigins: cfg.corsOrigins,
  trustProxyHops: cfg.trustProxyHops,
  allowInsecureWebhooks: cfg.allowInsecureWebhooks,
  relay: cfg.relay ? new PaymentRelay({
    networkPassphrase: client.config.networkPassphrase,
    getDeviceSigners: async (h) => {
      const [device, policy] = await Promise.all([client.getDevice(h), client.getPolicy(h)])
      if (!device?.active) return []
      return [device.owner, device.agent, ...(policy ? [policy.agent] : [])]
    },
    requiresSun: async (h) => (await client.getTagProfile(h))?.sun === true,
  }) : undefined,
  gaian: cfg.gaian
    ? new GaianBridge({ client: new GaianClient(cfg.gaian), defaultCountry: cfg.gaian.country })
    : undefined,
}))

server.listen(cfg.port, () => log(`listening on :${cfg.port} (${keys.size} key(s), Gaian ${cfg.gaian ? cfg.gaian.baseUrl : 'off'}, contracts ${client.contracts.paymentEscrow.slice(0, 6)}…)`))

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { hub.close(); server.close(() => process.exit(0)) })
}
