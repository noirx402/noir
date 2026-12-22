/**
 * A tap on a card linked on this phone, live on Stellar Testnet, through the
 * same payFromLinkedCard that Receive and Tap to pay call: the card pays USDC
 * from its tap balance, and the wrong token, a short balance and an over-limit
 * amount are refused with nothing charged. Then the agent's spare XLM and the
 * tap balance both return to the owner.
 *
 * Writes an evidence file to ../deploy-evidence/.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'
import { stellarService } from '@/services/stellar-service'
import { walletService } from '@/services/wallet'
import { secureSetItem } from '@/services/secureStorage'
import { minReceive } from '@/domain/swap'
import { x402, defaultCardPolicy, defaultCardAsset } from '@/domain/x402'
import { payFromLinkedCard, toStroops, CardRefusedError, type ChargeUnit } from '@/lib/linkedCardPayment'
import { useAppStore } from '@/store/useAppStore'

const EXPLORER = 'https://stellar.expert/explorer/testnet'
const AGENT_INDEX = 902
const usdc = defaultCardAsset() as { code: string; issuer: string }

interface Step { step: string; hash?: string; detail?: string }
const steps: Step[] = []
const record = (s: Step) => { steps.push(s); console.log(`[linked-card] ${s.step}${s.hash ? ` → ${s.hash}` : ''}${s.detail ? ` (${s.detail})` : ''}`) }

const owner = Keypair.random(), agent = Keypair.random()
const deviceHash = randomBytes(32).toString('hex')
const device = { id: 'live', label: 'Live card', deviceUidHash: deviceHash, agentPublicKey: agent.publicKey(), status: 'active', createdAt: new Date().toISOString() } as any
const charge = (amount: number, unit: ChargeUnit) => payFromLinkedCard({ device, unit, amountStroops: toStroops(amount), receiptTitle: 'Tap payment received' })
const fresh = async (pub: string) => { stellarService.invalidateBalance(pub); return stellarService.getBalanceStrict(pub) }
const usdcOf = async (pub: string) => Number((await fresh(pub)).tokens?.find((t) => t.code === usdc.code && t.issuer === usdc.issuer)?.balance ?? 0)

describe('linked card tap on Testnet (app code)', () => {
  beforeAll(async () => {
    vi.spyOn(walletService, 'loadKeys').mockResolvedValue({ stellarSecret: owner.secret(), stellarPublic: owner.publicKey() } as any)
    expect(await stellarService.fundAccount(owner.publicKey())).toBe(true)
    await secureSetItem(`x402.agent.${AGENT_INDEX}.secret`, agent.secret())
    await secureSetItem('x402.agents.index', JSON.stringify([AGENT_INDEX]))
    await x402.linkAgentToDevice(AGENT_INDEX, deviceHash)
    vi.spyOn(x402, 'resolveAgentIndex').mockResolvedValue(AGENT_INDEX)
    const quote = await stellarService.swapQuote({ from: 'native', to: usdc, amount: '50' })
    const r = await stellarService.submitSwap({ sourceSecret: owner.secret(), from: 'native', to: usdc, sendAmount: '50', minReceive: minReceive(quote!.receive), path: quote!.path })
    if ('error' in r) throw new Error(r.error)
    await x402.registerDeviceAndAgentOnChain({ walletSecret: owner.secret(), deviceHashHex: deviceHash, agentPublicKey: agent.publicKey(), policy: defaultCardPolicy('USDC') })
    const hash = await x402.fundEscrow({ walletSecret: owner.secret(), deviceHashHex: deviceHash, amountXlm: 5 })
    record({ step: 'card linked with the default USDC policy, 5 USDC added to its tap balance', hash, detail: 'agent account not opened yet' })
  }, 240_000)

  it('refuses the wrong token, a short balance and an over-limit amount, charging nothing', async () => {
    for (const [amount, unit, why] of [[2, 'XLM', /pays in USDC, not XLM/], [6, 'USDC', /only 5 USDC/], [101, 'USDC', /limit of 100 USDC/]] as const) {
      const e: any = await charge(amount, unit).catch((x) => x)
      expect(e).toBeInstanceOf(CardRefusedError)
      expect(e.message).toMatch(why)
      record({ step: `${amount} ${unit} refused`, detail: e.message })
    }
    expect(await x402.getEscrowBalance(deviceHash, owner.publicKey())).toBe(toStroops(5))
    expect(useAppStore.getState().transactions).toEqual([])
  }, 120_000)

  it('an agent account without enough XLM for the fee: refused by Stellar, nothing charged', async () => {
    const opened = await stellarService.submitCreateAccount({ sourceSecret: owner.secret(), destination: agent.publicKey(), amount: '1.0110000' })
    if ('error' in opened) throw new Error(opened.error)
    const e: any = await charge(2, 'USDC').catch((x) => x)
    expect(e).toBeInstanceOf(CardRefusedError)
    expect(e).toMatchObject({ fix: 'topup', message: expect.stringContaining('network fee') })
    expect(await x402.getEscrowBalance(deviceHash, owner.publicKey())).toBe(toStroops(5))
    expect(useAppStore.getState().transactions).toEqual([])
    record({ step: '2 USDC refused, agent has 0.011 XLM to spend', detail: e.message })
  }, 120_000)

  it('pays 2 USDC from the tap balance into this wallet; the agent only pays the fee', async () => {
    await x402.topUpAgent(200, owner.secret(), AGENT_INDEX)
    const xlmBefore = (await fresh(agent.publicKey())).xlm
    const before = await usdcOf(owner.publicKey())
    const paid = await charge(2, 'USDC')
    expect(paid.unconfirmed).toBe(false)
    for (let i = 0; i < 20 && (await stellarService.getTransactionStatus(paid.hash)).status === 'NOT_FOUND'; i++) await new Promise((r) => setTimeout(r, 1500))
    expect((await stellarService.getTransactionStatus(paid.hash)).status).toBe('SUCCESS')
    expect(await x402.getEscrowBalance(deviceHash, owner.publicKey())).toBe(toStroops(3))
    await vi.waitFor(async () => expect((await usdcOf(owner.publicKey())) - before).toBeCloseTo(2, 6), { timeout: 30_000, interval: 2_000 })
    const fee = xlmBefore - (await fresh(agent.publicKey())).xlm
    expect(fee).toBeGreaterThan(0)
    record({ step: 'tap paid 2 USDC from the tap balance', hash: paid.hash, detail: `network fee ${fee.toFixed(7)} XLM from the agent` })
  }, 120_000)

  it('returns the agent’s spare XLM without revoking, then unlinking returns the tap balance', async () => {
    const r = await x402.sweepAgentFunds(owner.publicKey(), AGENT_INDEX, 1)
    if ('error' in r) throw new Error(r.error)
    expect((await fresh(agent.publicKey())).xlm).toBeCloseTo(2, 3) // 1 reserve + 1 for fees
    record({ step: 'spare agent XLM returned to the owner, 1 XLM left for fees', hash: r.hash })
    const again = await charge(1, 'USDC')
    for (let i = 0; i < 20 && (await stellarService.getTransactionStatus(again.hash)).status === 'NOT_FOUND'; i++) await new Promise((res) => setTimeout(res, 1500))
    expect((await stellarService.getTransactionStatus(again.hash)).status).toBe('SUCCESS')
    record({ step: 'the card still pays 1 USDC with 1 XLM kept for fees', hash: again.hash })
    const out = await x402.unlinkDevice({ walletSecret: owner.secret(), deviceHashHex: deviceHash, agentPublicKey: agent.publicKey() })
    expect(out).toMatchObject({ agentRevoked: true, sweptStroops: toStroops(2), deviceRevoked: true })
    record({ step: 'unlinked: 2 USDC swept back to the owner' })
  }, 240_000)

  afterAll(() => {
    if (steps.length === 0) return
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
    const rows = steps.map((s, i) => `| ${i + 1} | ${s.step}${s.detail ? `: ${s.detail}` : ''} | ${s.hash ? `[\`${s.hash.slice(0, 12)}…\`](${EXPLORER}/tx/${s.hash})` : ''} |`)
    writeFileSync(path.resolve(__dirname, `../../deploy-evidence/linked-card-testnet-${stamp}.md`), [
      `# Linked card tap, Testnet run ${stamp}`, '',
      'Generated by `frontend/testnet/linked-card.testnet.ts` (`npm run test:testnet`): the same',
      '`payFromLinkedCard` the Receive and Tap to pay screens call. No phone or NFC tag involved.', '',
      `- payment_escrow \`${process.env.EXPO_PUBLIC_PAYMENT_ESCROW_CONTRACT ?? ''}\``,
      `- Owner [\`${owner.publicKey()}\`](${EXPLORER}/account/${owner.publicKey()}), agent [\`${agent.publicKey()}\`](${EXPLORER}/account/${agent.publicKey()})`, '',
      '| # | Step | Transaction |', '|---|------|-------------|', ...rows, '',
    ].join('\n'))
  })
})
