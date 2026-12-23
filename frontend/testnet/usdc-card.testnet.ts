/**
 * A USDC tap card, live on Stellar Testnet, through the app's own code:
 *
 *   swap XLM → USDC (DEX) → link a card with the default USDC policy
 *   (100/payment, 500/day) → fund its escrow with 5 USDC → the agent pays
 *   2 USDC straight to a payee (payment_escrow.pay, no claim) → over-limit
 *   payment refused → unlink: the rest sweeps back to the owner.
 *
 * Writes an evidence file to ../deploy-evidence/.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'
import { stellarService } from '@/services/stellar-service'
import { secureSetItem } from '@/services/secureStorage'
import { KNOWN_ASSETS } from '@/domain/assets'
import { minReceive } from '@/domain/swap'
import { x402, defaultCardPolicy, tokenContractOf, tokenLabel } from '@/domain/x402'

const EXPLORER = 'https://stellar.expert/explorer/testnet'
const STROOPS = 10_000_000n
const USDC = KNOWN_ASSETS.testnet.find((a) => a.code === 'USDC')!
const usdc = { code: USDC.code, issuer: USDC.issuer }
const AGENT_INDEX = 901

interface Step { step: string; hash?: string; detail?: string }
const steps: Step[] = []
const record = (s: Step) => { steps.push(s); console.log(`[usdc-card] ${s.step}${s.hash ? ` → ${s.hash}` : ''}${s.detail ? ` (${s.detail})` : ''}`) }
const usdcOf = async (pub: string) =>
  Number((await stellarService.getBalanceStrict(pub)).tokens.find((t) => t.code === usdc.code && t.issuer === usdc.issuer)?.balance ?? 0)

describe('USDC card on Testnet: link, fund, pay directly, unlink (app code)', () => {
  const owner = Keypair.random(), agent = Keypair.random(), shop = Keypair.random()
  const deviceHash = randomBytes(32).toString('hex')

  beforeAll(async () => {
    for (const k of [owner, agent, shop]) expect(await stellarService.fundAccount(k.publicKey())).toBe(true)
    await secureSetItem(`x402.agent.${AGENT_INDEX}.secret`, agent.secret())
    record({ step: 'owner, agent and payee funded by Friendbot', detail: `owner ${owner.publicKey()}, payee ${shop.publicKey()}` })
  }, 120_000)

  it('owner swaps 50 XLM for USDC', async () => {
    const quote = await stellarService.swapQuote({ from: 'native', to: usdc, amount: '50' })
    expect(quote).not.toBeNull()
    const r = await stellarService.submitSwap({
      sourceSecret: owner.secret(), from: 'native', to: usdc, sendAmount: '50', minReceive: minReceive(quote!.receive), path: quote!.path,
    })
    if ('error' in r) throw new Error(r.error)
    record({ step: 'swap 50 XLM → USDC (trustline added in the same tx)', hash: r.hash, detail: `quoted ${quote!.receive} USDC` })
    expect(await usdcOf(owner.publicKey())).toBeGreaterThan(5)
  }, 120_000)

  it('links a card with the default USDC policy (100 a payment, 500 a day)', async () => {
    const policy = defaultCardPolicy('USDC')
    expect(policy.token).toBe(tokenContractOf(usdc))
    await x402.registerDeviceAndAgentOnChain({ walletSecret: owner.secret(), deviceHashHex: deviceHash, agentPublicKey: agent.publicKey(), policy })
    const onChain = await x402.getAgentPolicy(deviceHash, owner.publicKey())
    expect(onChain?.asset).toBe(tokenContractOf(usdc))
    expect(onChain?.maxAmountStroops).toBe(100n * STROOPS)
    expect(onChain?.dailyCapStroops).toBe(500n * STROOPS)
    expect(tokenLabel(await x402.cardToken(deviceHash, owner.publicKey()))).toBe('USDC')
    record({ step: 'card linked: USDC policy 100/payment, 500/day' })
  }, 120_000)

  it('funds the card with 5 USDC from the wallet’s USDC', async () => {
    const before = await usdcOf(owner.publicKey())
    const hash = await x402.fundEscrow({ walletSecret: owner.secret(), deviceHashHex: deviceHash, amountXlm: 5 })
    record({ step: 'fund_escrow 5 USDC', hash })
    expect(await x402.getEscrowBalance(deviceHash, owner.publicKey())).toBe(5n * STROOPS)
    expect(await x402.getEscrowToken(deviceHash, owner.publicKey())).toBe(tokenContractOf(usdc))
    expect(before - (await usdcOf(owner.publicKey()))).toBeCloseTo(5, 6)
  }, 120_000)

  it('the agent pays 2 USDC straight to the payee, with nothing left to claim', async () => {
    const add = await stellarService.changeTrust({ sourceSecret: shop.secret(), code: usdc.code, issuer: usdc.issuer })
    if ('error' in add) throw new Error(add.error)
    record({ step: 'payee adds a USDC trustline', hash: add.hash })
    const hash = await x402.authorizeFromEscrow({
      agentIndex: AGENT_INDEX, deviceHashHex: deviceHash, merchant: shop.publicKey(), amountStroops: 2n * STROOPS,
    })
    // invokeContract returns at submission; wait for the ledger.
    for (let i = 0; i < 20 && (await usdcOf(shop.publicKey())) < 2; i++) await new Promise((r) => setTimeout(r, 1500))
    record({ step: 'payment_escrow.pay 2 USDC to the payee (no claim)', hash })
    expect(await usdcOf(shop.publicKey())).toBeCloseTo(2, 6)
    expect(Number(await x402.getPendingBalance(shop.publicKey()))).toBe(0)
    expect(await x402.getEscrowBalance(deviceHash, owner.publicKey())).toBe(3n * STROOPS)
  }, 120_000)

  it('refuses a payment over the 100 USDC per-payment limit', async () => {
    await expect(x402.authorizeFromEscrow({
      agentIndex: AGENT_INDEX, deviceHashHex: deviceHash, merchant: shop.publicKey(), amountStroops: 101n * STROOPS,
    })).rejects.toThrow()
    record({ step: '101 USDC refused (per-payment limit 100)' })
  }, 120_000)

  it('unlinks: the 3 USDC left sweep back to the owner', async () => {
    const before = await usdcOf(owner.publicKey())
    const result = await x402.unlinkDevice({ walletSecret: owner.secret(), deviceHashHex: deviceHash, agentPublicKey: agent.publicKey() })
    expect(result).toMatchObject({ agentRevoked: true, sweptStroops: 3n * STROOPS, deviceRevoked: true })
    expect((await usdcOf(owner.publicKey())) - before).toBeCloseTo(3, 6)
    record({ step: 'unlinked: agent revoked, 3 USDC swept back, device revoked' })
  }, 180_000)

  afterAll(() => {
    if (steps.length === 0) return
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
    const rows = steps.map((s, i) => `| ${i + 1} | ${s.step}${s.detail ? ` — \`${s.detail}\`` : ''} | ${s.hash ? `[\`${s.hash.slice(0, 12)}…\`](${EXPLORER}/tx/${s.hash})` : ''} |`)
    writeFileSync(path.resolve(__dirname, `../../deploy-evidence/usdc-card-testnet-${stamp}.md`), [
      `# USDC card Testnet run — ${stamp}`,
      '',
      'Generated by `frontend/testnet/usdc-card.testnet.ts` (`npm run test:testnet`): the app\'s own `x402`',
      'and `stellarService` code against the deployed Testnet contracts and Circle\'s Testnet USDC.',
      '',
      `- payment_escrow \`${process.env.EXPO_PUBLIC_PAYMENT_ESCROW_CONTRACT ?? ''}\``,
      `- Owner [\`${owner.publicKey()}\`](${EXPLORER}/account/${owner.publicKey()}), payee [\`${shop.publicKey()}\`](${EXPLORER}/account/${shop.publicKey()})`,
      '',
      '| # | Step | Transaction |',
      '|---|------|-------------|',
      ...rows,
      '',
    ].join('\n'))
  })
})
