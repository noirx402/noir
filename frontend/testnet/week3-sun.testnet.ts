/**
 * Sprint 2 week 3, live on Stellar Testnet:
 *  - device_registry records each tag's hardware profile (NTAG213, NTAG215,
 *    NTAG216, NTAG424 DNA) through the app's own registration code, and the
 *    owner turns SUN on for the NTAG 424 card.
 *  - The payment gateway (the relay) reads that profile from the contract and
 *    refuses a proof-less request (a copied UID) and a replayed tap proof.
 *  - The owner's phone (handleOwnerRequest) verifies the SUN message with the
 *    card's diversified keys: a genuine tap pays from escrow on-chain; a
 *    cloned, replayed, out-of-order or tampered tap is refused before any
 *    payment is signed.
 *
 * No physical tag runs here: the tap proofs are made with the SDK's
 * makeSunMessage from the same diversified keys a provisioned card holds.
 * Writes an evidence file to ../deploy-evidence/.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { Keypair, scValToNative } from '@stellar/stellar-sdk'
import { createPaymentRequest, signPaymentRequest, type SignedPaymentRequest } from '@noirx402/agent-sdk'
import { stellarService } from '@/services/stellar-service'
import { walletService } from '@/services/wallet'
import { secureSetItem } from '@/services/secureStorage'
import { x402, defaultCardPolicy, tokenContractOf } from '@/domain/x402'
import { Config } from '@/constants/config'
import { AppConfig } from '@/constants/config'
import type { TagModel } from '@/lib/nfcHardware'
import {
  handleOwnerRequest, sunConfigFromTap, getCardSun, setCardSun, type OwnerCard, type OwnerDeps, type OwnerOutcome,
} from '@/services/paymentRelay'
// Week 3 additions not yet in the npm release of the SDK: read from the repo.
import { deriveCardKeys, makeSunMessage } from '../../sdk/agent-sdk/src/sun'
import { PaymentRelay, RelayError } from '../../sdk/noir-api/src/relay'

const EXPLORER = 'https://stellar.expert/explorer/testnet'
const AGENT_INDEX = 903

interface Step { step: string; hash?: string; detail?: string }
const steps: Step[] = []
const record = (s: Step) => { steps.push(s); console.log(`[week3] ${s.step}${s.hash ? ` → ${s.hash}` : ''}${s.detail ? ` (${s.detail})` : ''}`) }

const owner = Keypair.random(), agent = Keypair.random(), merchant = Keypair.random()
const hashes: Record<Exclude<TagModel, 'unknown'>, string> = {
  NTAG213: randomBytes(32).toString('hex'),
  NTAG215: randomBytes(32).toString('hex'),
  NTAG216: randomBytes(32).toString('hex'),
  NTAG424_DNA: randomBytes(32).toString('hex'),
}
const card424 = hashes.NTAG424_DNA
const uid = '04' + randomBytes(6).toString('hex')
// The owner's phone holds one master key; each card's keys are diversified from it (AN10922).
const keys = deriveCardKeys(randomBytes(16).toString('hex'), uid)
const sunUrl = (counter: number) => {
  const m = makeSunMessage(keys, uid, counter)
  return { m, url: `https://noir.example/t?picc_data=${m.picc}&cmac=${m.cmac}` }
}

const readProfile = async (hash: string) => scValToNative(await stellarService.readContract({
  contractId: AppConfig.stellar.deviceRegistryContract!, method: 'get_profile', args: [stellarService.deviceHashScVal(hash)], source: owner.publicKey(),
})) as { model: number; sun: boolean }

const card: OwnerCard = { deviceHash: card424, label: 'NTAG 424 card', agentIndex: AGENT_INDEX, agentPublicKey: agent.publicKey(), agentSecret: agent.secret() }
const seen = new Set<string>()
const paid: string[] = []
const deps: OwnerDeps = {
  networkPassphrase: Config.networkPassphrase,
  getPolicy: async (c) => {
    const p = await x402.getAgentPolicy(c.deviceHash, owner.publicKey())
    return p && { agent: p.agent, asset: p.asset, maxAmount: p.maxAmountStroops, expiresAt: p.expiresAt === 0n ? null : new Date(Number(p.expiresAt) * 1000), periodSecs: p.periodSecs, periodCap: p.dailyCapStroops }
  },
  getDailyRemaining: async (c) => (await x402.getDailyRemaining(c.deviceHash, c.agentPublicKey, owner.publicKey())).remaining,
  getEscrow: (c) => x402.getEscrowBalance(c.deviceHash, owner.publicKey()),
  getAutoApprove: async () => 0n,
  getSun: getCardSun,
  setSun: setCardSun,
  seen: async (n) => seen.has(n),
  markSeen: async (n) => { seen.add(n) },
  pay: async (c, to, amount, asset) => {
    const h = await x402.authorizeFromEscrow({ agentIndex: c.agentIndex, deviceHashHex: c.deviceHash, merchant: to, amountStroops: amount, token: asset })
    paid.push(h)
    return h
  },
  confirm: async () => true, // the owner approves on the sign sheet
  report: async () => {},
}

const xlm = () => tokenContractOf('native')
const request = (sun?: { picc: string; cmac: string }): SignedPaymentRequest => signPaymentRequest(createPaymentRequest({
  network: Config.networkPassphrase, deviceHash: card424, merchant: merchant.publicKey(), asset: xlm(), amount: 1_000_000n, label: 'Week 3 shop', sun,
}), merchant.secret())

const relay = new PaymentRelay({
  networkPassphrase: Config.networkPassphrase,
  getDeviceSigners: async () => [owner.publicKey(), agent.publicKey()],
  requiresSun: async (h) => (await readProfile(h)).sun === true, // live device_registry
})
const relayCode = async (s: SignedPaymentRequest) => { try { await relay.submit(s); return 'accepted' } catch (e) { return (e as RelayError).code } }

describe('Sprint 2 week 3: tag profiles and NTAG 424 DNA SUN on Testnet', () => {
  beforeAll(async () => {
    vi.spyOn(walletService, 'loadKeys').mockResolvedValue({ stellarSecret: owner.secret(), stellarPublic: owner.publicKey() } as any)
    for (const kp of [owner, agent, merchant]) expect(await stellarService.fundAccount(kp.publicKey())).toBe(true)
    await secureSetItem(`x402.agent.${AGENT_INDEX}.secret`, agent.secret())
    await secureSetItem('x402.agents.index', JSON.stringify([AGENT_INDEX]))
    await x402.linkAgentToDevice(AGENT_INDEX, card424)
    vi.spyOn(x402, 'resolveAgentIndex').mockResolvedValue(AGENT_INDEX)
  }, 120_000)

  it('registers each tag type with its hardware profile', async () => {
    const want = { NTAG213: 1, NTAG215: 2, NTAG216: 3, NTAG424_DNA: 4 } as const
    for (const model of Object.keys(hashes) as (keyof typeof hashes)[]) {
      await x402.registerDeviceAndAgentOnChain({
        walletSecret: owner.secret(), deviceHashHex: hashes[model], agentPublicKey: agent.publicKey(), tagModel: model, policy: defaultCardPolicy('XLM'),
      })
      const p = await readProfile(hashes[model])
      expect(p).toEqual({ model: want[model], sun: false })
      record({ step: `${model} registered with its profile`, detail: `get_profile → model ${p.model}, sun ${p.sun}; device ${hashes[model].slice(0, 12)}…` })
    }
  }, 300_000)

  it('the owner sets the NTAG 424 card up for SUN and records it on-chain', async () => {
    const first = sunUrl(1)
    await setCardSun(card424, sunConfigFromTap(keys, first.url)) // checked against one genuine tap
    expect(await x402.setTagProfileOnChain({ walletSecret: owner.secret(), deviceHashHex: card424, tagModel: 'NTAG424_DNA', sun: true })).toBe(true)
    expect(await readProfile(card424)).toEqual({ model: 4, sun: true })
    const h = await x402.fundEscrow({ walletSecret: owner.secret(), deviceHashHex: card424, amountXlm: 2, token: xlm() })
    record({ step: 'SUN keys saved on the phone, set_profile(sun=true) on-chain, 2 XLM in the tap balance', hash: h, detail: `UID ${uid}, last counter 1` })
  }, 180_000)

  it('gateway: refuses a request without a tap proof and a replayed proof; takes a fresh one', async () => {
    expect(await relayCode(request())).toBe('sun_required')
    record({ step: 'gateway refused a request with no tap proof (UID copied to a plain tag)', detail: 'sun_required' })
    const tap = makeSunMessage(keys, uid, 50)
    expect(await relayCode(request(tap))).toBe('accepted')
    expect(await relayCode(request(tap))).toBe('sun_replayed')
    record({ step: 'gateway accepted a fresh tap proof, then refused the same proof in a new request', detail: 'sun_replayed' })
  }, 120_000)

  const run = (sun?: { picc: string; cmac: string }) => handleOwnerRequest(randomBytes(16).toString('hex'), request(sun), card, deps)

  it('phone: a genuine tap pays from escrow on-chain', async () => {
    const r = await run(sunUrl(2).m)
    expect(r.outcome).toBe('paid')
    const hash = (r as Extract<OwnerOutcome, { outcome: 'paid' }>).txHash
    record({ step: 'genuine tap (counter 2) verified on the phone and paid 0.1 XLM via payment_escrow.pay', hash })
    expect((await getCardSun(card424))!.lastCounter).toBe(2)
  }, 180_000)

  it('phone: cloned, replayed, out-of-order and tampered taps are refused, nothing paid', async () => {
    const before = paid.length
    const clone = makeSunMessage(deriveCardKeys(randomBytes(16).toString('hex'), uid), uid, 3)
    const replay = sunUrl(2).m // a recorded counter-2 tap
    const older = makeSunMessage(keys, uid, 1)
    const good = makeSunMessage(keys, uid, 4)
    const tampered = { ...good, cmac: good.cmac.slice(0, -1) + (good.cmac.endsWith('0') ? '1' : '0') }
    for (const [name, sun] of [['no proof (copied UID)', undefined], ['cloned card', clone], ['replayed tap', replay], ['out-of-order tap', older], ['tampered MAC', tampered]] as const) {
      const r = await run(sun)
      expect(r.outcome).toBe('declined')
      record({ step: `${name} refused on the phone`, detail: (r as { reason: string }).reason })
    }
    expect(paid.length).toBe(before)
    // 2 XLM funded, 0.1 paid by the genuine tap, nothing since.
    // Testnet RPC sits behind several nodes, and one may be a ledger behind: wait for it.
    let bal = 0n
    for (let i = 0; i < 15 && (bal = await x402.getEscrowBalance(card424, owner.publicKey())) !== 19_000_000n; i++) await new Promise((r) => setTimeout(r, 2000))
    expect(bal).toBe(19_000_000n)
  }, 180_000)

  afterAll(() => {
    const ids = `device_registry ${AppConfig.stellar.deviceRegistryContract}, agent_registry ${AppConfig.stellar.agentRegistryContract}, payment_escrow ${AppConfig.stellar.paymentEscrowContract}`
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
    const lines = [
      `# Sprint 2 week 3: tag profiles and NTAG 424 DNA SUN on Testnet (${ts})`,
      '',
      `Contracts: ${ids}.`,
      `Owner ${owner.publicKey()}, agent ${agent.publicKey()}, merchant ${merchant.publicKey()}.`,
      'Tap proofs are made with the SDK\'s makeSunMessage from AN10922-diversified keys (no physical tag in this run).',
      '',
      '| Step | Transaction / result |',
      '| --- | --- |',
      ...steps.map((s) => `| ${s.step} | ${s.hash ? `[${s.hash.slice(0, 12)}…](${EXPLORER}/tx/${s.hash})` : ''}${s.detail ? ` ${s.detail}` : ''} |`),
      '',
    ]
    writeFileSync(path.resolve(__dirname, `../../deploy-evidence/week3-sun-testnet-${ts}.md`), lines.join('\n'))
  })
})
