import Link from 'next/link'
import { DocPage } from '@/components/DocPage'
import { CodeBlock } from '@/components/CodeBlock'
import { docMetadata } from '@/lib/docs'

export const metadata = docMetadata('sdk')

const READS = [
  ['getPolicy(deviceHash)', 'NoirAgentPolicy | null', 'Agent, maxAmount, asset, expiresAt, periodSecs, periodCap'],
  ['getPeriodRemaining(deviceHash, agent)', '{ remaining, resetsAt }', 'Left in today’s window; null with no daily limit'],
  ['getDeviceOwner(deviceHash)', 'string | null', 'Owner wallet address'],
  ['listDevices(wallet)', 'string[]', 'Device hashes registered to a wallet'],
  ['getEscrowBalance(deviceHash)', 'bigint', 'Escrowed amount, smallest unit'],
  ['getPendingBalance(merchant)', 'bigint', 'What the merchant can claim'],
  ['checkPayment({ deviceHash, agent, asset, amount })', 'PaymentCheck', '{ ok } or { ok: false, reason }'],
]

const OPS = [
  ['authorize', 'agent', 'deviceHash, merchant, asset, amount, nonce'],
  ['claim', 'merchant', 'token'],
  ['registerAgent', 'owner', 'deviceHash, agent, asset, maxAmount, expiresAt?, periodSecs?, periodCap?'],
  ['revokeAgent', 'owner', 'deviceHash'],
  ['fundEscrow', 'owner', 'deviceHash, token, amount'],
  ['defundEscrow', 'owner', 'deviceHash, token, amount'],
]

export default function Sdk() {
  return (
    <DocPage slug="sdk">
      <CodeBlock lang="bash" code="npm install @noirx402/agent-sdk @stellar/stellar-sdk" />
      <p>Works in Node 22.23.4+ (or 24.22.1+), browsers and React Native. Secret keys never pass through the SDK unless you choose <code>keypairSigner</code> on a server.</p>

      <h2 id="client">Create a client</h2>
      <CodeBlock lang="ts" code={`
import { NoirAgentClient, TESTNET } from '@noirx402/agent-sdk'

const noir = new NoirAgentClient()                      // Noir on Testnet
const viaMyRpc = new NoirAgentClient({ rpcUrl: 'https://my-rpc.example' })
const myDeploy = new NoirAgentClient({ network: {
  rpcUrl, networkPassphrase, contracts: { deviceRegistry, agentRegistry, paymentEscrow },
} })
`} />

      <h2 id="reads">Reads</h2>
      <div className="table-wrap"><table className="doc-table">
        <thead><tr><th>Method</th><th>Returns</th><th>Notes</th></tr></thead>
        <tbody>{READS.map(([m, r, n]) => <tr key={m}><td><code>{m}</code></td><td><code>{r}</code></td><td>{n}</td></tr>)}</tbody>
      </table></div>
      <p>
        <code>checkPayment</code> asks the contract’s own <code>check_payment</code>, so it can never disagree with what{' '}
        <code>authorize</code> enforces. Refusal reasons: <code>no_agent</code>, <code>wrong_agent</code>, <code>wrong_asset</code>,{' '}
        <code>invalid_amount</code>, <code>over_limit</code>, <code>over_period_cap</code>, <code>expired</code>, <code>insufficient_escrow</code>.
      </p>

      <h2 id="signers">Signers</h2>
      <p>Writes take a <code>NoirSigner</code>: any object with <code>publicKey</code> and <code>signTransaction(xdr, {'{ networkPassphrase }'})</code> — the Freighter / Stellar Wallets Kit shape.</p>
      <CodeBlock lang="ts" code={`
import { keypairSigner } from '@noirx402/agent-sdk'

const agent = keypairSigner(process.env.AGENT_SECRET!)   // server-side agent
const merchant = walletKitSigner                         // a connected browser wallet
`} />

      <h3 id="wallet-signers">From a connected wallet</h3>
      <CodeBlock lang="ts" code={`
import { noirExtensionSigner, walletSigner } from '@noirx402/agent-sdk'

const signer = await noirExtensionSigner()            // the Noir extension
const { address } = await StellarWalletsKit.getAddress()
const kitSigner = walletSigner(StellarWalletsKit, address) // any Stellar Wallets Kit wallet
`} />

      <h2 id="amounts">Amounts</h2>
      <p>Contracts work in stroops (1 XLM = 10,000,000). Convert exactly, without floats:</p>
      <CodeBlock lang="ts" code={`
import { toStroops, fromStroops } from '@noirx402/agent-sdk'

toStroops('2.5')          // 25000000n
fromStroops(25000000n)    // '2.5'
`} />

      <h2 id="pay">Tap-to-pay and claim</h2>
      <CodeBlock lang="ts" code={`
const { hash, nonce } = await noir.authorizePayment({
  agent, deviceHash, merchant: merchantAddress, asset, amount: 10_000_000n,
})
// later, in batch:
await noir.claim({ merchant, token: asset })
`} />
      <p><code>nonce</code> must strictly increase per device and agent; the default (milliseconds since epoch) does. Refusals throw <code>NoirContractError</code> with the contract’s error name, e.g. <code>AgentNotAuthorized</code>, <code>InsufficientBalance</code>, <code>DuplicateAuth</code>.</p>

      <h2 id="operations">Every operation</h2>
      <p><code>execute(signer, op)</code> runs any write. The signer is the acting account:</p>
      <div className="table-wrap"><table className="doc-table">
        <thead><tr><th><code>op.kind</code></th><th>Signer</th><th>Fields</th></tr></thead>
        <tbody>{OPS.map(([k, s, f]) => <tr key={k}><td><code>{k}</code></td><td>{s}</td><td><code>{f}</code></td></tr>)}</tbody>
      </table></div>
      <CodeBlock lang="ts" code={`
await noir.execute(ownerWallet, {
  kind: 'registerAgent', deviceHash, agent: agentAddress, asset,
  maxAmount: 50_000_000n, expiresAt: new Date('2027-01-01'),
  periodSecs: 86_400, periodCap: 500_000_000n, // at most 50 XLM a day
})
await noir.execute(ownerWallet, { kind: 'fundEscrow', deviceHash, token: asset, amount: 100_000_000n })
`} />
      <h3 id="sign-elsewhere">Sign somewhere else</h3>
      <p>Whoever signs runs <code>checkPrepared</code> first (SDK 0.6.0 and later). It throws <code>PreparedMismatchError</code> unless the transaction is exactly your operation.</p>
      <CodeBlock lang="ts" code={`
import { checkPrepared, TESTNET } from '@noirx402/agent-sdk'

const unsignedXdr = await noir.prepare(sourceAddress, op) // simulated, fees and footprint set

// On the signing side: your own operation and your own network settings
const { networkPassphrase, contracts } = TESTNET
const tx = checkPrepared(unsignedXdr, { source: sourceAddress, op, networkPassphrase, contracts })
const signedXdr = await hardwareWallet.sign(tx.toXDR())

const hash = await noir.submit(signedXdr)                 // resolves once confirmed
`} />
      <p>The fee and the sequence number are not checked: look at <code>tx.fee</code> (in stroops) before you sign. The transaction expires 5 minutes after <code>prepare</code>, so sign soon.</p>

      <h2 id="events">Events</h2>
      <CodeBlock lang="ts" code={`
const stop = noir.watch({
  types: ['payment.authorized', 'payment.paid'],
  token: asset, // optional, SDK 0.6.0 and later: only events in this token
  onEvent: (e) => {
    if (e.type !== 'payment.authorized' && e.type !== 'payment.paid') return
    const payee = e.type === 'payment.paid' ? e.recipient : e.merchant
    if (payee !== myMerchantAddress || e.token !== asset) return
    if (seenEvents.has(e.id)) return           // each event pays for one order
    const order = findOpenOrder(e.amount)      // the exact price, in the token's smallest unit
    if (!order) return
    seenEvents.add(e.id)
    markOrderPaid(order, e.txHash)
  },
})

const page = await noir.getEvents({ startLedger })   // or { cursor }
const all = await noir.pastEvents(latestLedger - 17_000) // RPC keeps about 7 days
`} />
      <p>Check the payee, token, exact amount and event id before you mark an order paid; <Link href="/docs/webhooks/#orders">Match a payment to an order</Link> says why. Event types and the webhook relay are covered in <Link href="/docs/webhooks/">Webhooks &amp; events</Link>.</p>
    </DocPage>
  )
}
