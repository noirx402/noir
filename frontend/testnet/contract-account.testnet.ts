/**
 * Paying a contract account (C...) on Testnet, through the app's own Stellar
 * service. Smart, passkey and post-quantum (ML-DSA, CAP-87) wallets on
 * Stellar are contract accounts, and a classic Payment can't reach them, so
 * Send pays them through the token's Stellar Asset Contract.
 *
 *   quote the Soroban fee for an XLM transfer to a contract account,
 *   send XLM to it and read the new balance from the XLM contract,
 *   refuse a memo (contract accounts don't read memos) before signing.
 *
 * The recipient is Noir's own device_registry contract: any contract address
 * works, and it is one that certainly exists. One stroop is sent.
 *
 * Run: `npm run test:testnet`. Writes ../deploy-evidence/contract-account-testnet-*.md.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { Asset, Keypair, Networks, Address, scValToNative } from '@stellar/stellar-sdk'
import { stellarService } from '@/services/stellar-service'

const EXPLORER = 'https://stellar.expert/explorer/testnet'
const RECIPIENT = process.env.EXPO_PUBLIC_DEVICE_REGISTRY_CONTRACT!
const XLM_SAC = Asset.native().contractId(Networks.TESTNET)

interface Step { step: string; hash?: string; detail?: string }
const steps: Step[] = []
const record = (s: Step) => { steps.push(s); console.log(`[contract-account] ${s.step}${s.hash ? ` → ${s.hash}` : ''}${s.detail ? ` (${s.detail})` : ''}`) }

const sacBalance = async (holder: string, source: string): Promise<bigint> =>
  BigInt(scValToNative(await stellarService.readContract({ contractId: XLM_SAC, method: 'balance', args: [Address.fromString(holder).toScVal()], source })))

describe('Send to a contract account on Testnet (app code)', () => {
  const alice = Keypair.random()

  beforeAll(async () => {
    expect(RECIPIENT).toMatch(/^C[A-Z2-7]{55}$/)
    expect(await stellarService.fundAccount(alice.publicKey())).toBe(true)
    record({ step: 'wallet funded by Friendbot', detail: alice.publicKey() })
  })

  it('quotes the Soroban fee, which is above the classic base fee', async () => {
    const fee = await stellarService.contractTransferFeeXlm({ source: alice.publicKey(), destination: RECIPIENT, amount: '0.0000001' })
    expect(fee).not.toBeNull()
    expect(fee!).toBeGreaterThan(0.00001)
    expect(fee!).toBeLessThan(0.05) // the Send screen's allowance before the quote arrives
    record({ step: 'fee quoted', detail: `${fee} XLM` })
  })

  it('sends XLM to the contract account through the XLM contract', async () => {
    const before = await sacBalance(RECIPIENT, alice.publicKey())
    const r = await stellarService.submitPayment({ sourceSecret: alice.secret(), destination: RECIPIENT, amount: '0.0000001' })
    if ('error' in r) throw new Error(r.error)
    record({ step: 'sent 0.0000001 XLM to a contract account', hash: r.hash, detail: RECIPIENT })
    const after = await sacBalance(RECIPIENT, alice.publicKey())
    expect(after - before).toBe(1n)
    record({ step: 'recipient balance read from the XLM contract', detail: `${before} → ${after} stroops` })
  })

  it('refuses a memo to a contract account before signing', async () => {
    const r = await stellarService.submitPayment({ sourceSecret: alice.secret(), destination: RECIPIENT, amount: '0.0000001', memo: 'invoice 42' })
    expect('error' in r && r.error).toMatch(/don’t use memos/)
    record({ step: 'memo to a contract account refused', detail: 'nothing signed' })
  })

  afterAll(() => {
    if (!steps.length) return
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
    const lines = [
      `# Send to a contract account: Testnet run ${stamp}`, '',
      'Frontend `testnet/contract-account.testnet.ts`, through `stellarService.submitPayment` (the app\'s Send path).',
      `Recipient: \`${RECIPIENT}\` (a contract account). XLM contract: \`${XLM_SAC}\`.`, '',
      '| Step | Transaction | Detail |', '|---|---|---|',
      ...steps.map((s) => `| ${s.step} | ${s.hash ? `[${s.hash.slice(0, 10)}…](${EXPLORER}/tx/${s.hash})` : ''} | ${s.detail ?? ''} |`),
    ]
    writeFileSync(path.resolve(__dirname, `../../deploy-evidence/contract-account-testnet-${stamp}.md`), lines.join('\n') + '\n')
  })
})
