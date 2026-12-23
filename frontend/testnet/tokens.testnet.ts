/**
 * Tokens on Testnet, through the app's own Stellar service:
 *
 *   swap XLM → USDC on the Stellar DEX (trustline added in the same tx),
 *   swap USDC → XLM, a too-tight slippage limit refused,
 *   transfers of XLM, USDC and a USDT-style token to a second wallet,
 *   a transfer to a wallet without the trustline refused before signing.
 *
 * USDC is Circle's Testnet USDC. Tether issues no Testnet USDT on Stellar,
 * so "USDT" here is a test token from a throwaway issuer: the same kind of
 * Stellar asset, so the same code path.
 *
 * Run: `npm run test:testnet`. Writes ../deploy-evidence/tokens-testnet-*.md.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'
import { stellarService } from '@/services/stellar-service'
import { KNOWN_ASSETS } from '@/domain/assets'
import { minReceive, fromUnits, toUnits } from '@/domain/swap'

const EXPLORER = 'https://stellar.expert/explorer/testnet'
const USDC = KNOWN_ASSETS.testnet.find((a) => a.code === 'USDC')!
const EURC = KNOWN_ASSETS.testnet.find((a) => a.code === 'EURC')!
const asRef = (a: { code: string; issuer: string }) => ({ code: a.code, issuer: a.issuer })

interface Step { step: string; hash?: string; detail?: string }
const steps: Step[] = []
const record = (s: Step) => { steps.push(s); console.log(`[tokens] ${s.step}${s.hash ? ` → ${s.hash}` : ''}${s.detail ? ` (${s.detail})` : ''}`) }
const ok = (r: { hash: string } | { error: string }, step: string, detail?: string): string => {
  if ('error' in r) throw new Error(`${step}: ${r.error}`)
  record({ step, hash: r.hash, detail })
  return r.hash
}
const tokenBalance = async (pub: string, a: { code: string; issuer: string }) =>
  (await stellarService.getBalanceStrict(pub)).tokens.find((t) => t.code === a.code && t.issuer === a.issuer)?.balance ?? null

describe('Tokens on Testnet: swaps and transfers (app code)', () => {
  const alice = Keypair.random(), bob = Keypair.random(), carol = Keypair.random(), tether = Keypair.random()
  const USDT = { code: 'USDT', issuer: tether.publicKey() }

  beforeAll(async () => {
    for (const k of [alice, bob, carol, tether]) {
      expect(await stellarService.fundAccount(k.publicKey())).toBe(true)
    }
    record({ step: 'four wallets funded by Friendbot', detail: `alice ${alice.publicKey()}, bob ${bob.publicKey()}` })
  })

  it('swaps XLM → USDC, adding the USDC trustline in the same transaction', async () => {
    expect(await tokenBalance(alice.publicKey(), USDC)).toBeNull()
    const quote = await stellarService.swapQuote({ from: 'native', to: asRef(USDC), amount: '50' })
    expect(quote).not.toBeNull()
    const min = minReceive(quote!.receive)
    ok(await stellarService.submitSwap({ sourceSecret: alice.secret(), from: 'native', to: asRef(USDC), sendAmount: '50', minReceive: min, path: quote!.path }),
      'swap 50 XLM → USDC', `quoted ${quote!.receive}, min ${min}`)
    const got = await tokenBalance(alice.publicKey(), USDC)
    expect(got).not.toBeNull()
    expect(toUnits(got!)).toBeGreaterThanOrEqual(toUnits(min))
    record({ step: 'alice holds USDC', detail: got! })
  })

  it('refuses a swap when the price is worse than the slippage limit', async () => {
    const quote = await stellarService.swapQuote({ from: 'native', to: asRef(USDC), amount: '5' })
    const greedy = fromUnits(toUnits(quote!.receive) * 2n) // demand twice the market
    const r = await stellarService.submitSwap({ sourceSecret: alice.secret(), from: 'native', to: asRef(USDC), sendAmount: '5', minReceive: greedy, path: quote!.path })
    expect(r).toHaveProperty('error')
    expect((r as any).error).toMatch(/slippage/)
    record({ step: 'swap demanding 2× the quote refused by the network', detail: (r as any).error })
  })

  it('swaps USDC → XLM', async () => {
    const before = (await stellarService.getBalanceStrict(alice.publicKey())).xlm
    const quote = await stellarService.swapQuote({ from: asRef(USDC), to: 'native', amount: '1' })
    expect(quote).not.toBeNull()
    ok(await stellarService.submitSwap({ sourceSecret: alice.secret(), from: asRef(USDC), to: 'native', sendAmount: '1', minReceive: minReceive(quote!.receive), path: quote!.path }),
      'swap 1 USDC → XLM', `quoted ${quote!.receive} XLM`)
    expect((await stellarService.getBalanceStrict(alice.publicKey())).xlm).toBeGreaterThan(before)
  })

  it('has no usable market for EURC on Testnet and says so through the quote', async () => {
    const quote = await stellarService.swapQuote({ from: 'native', to: asRef(EURC), amount: '10' })
    record({ step: 'EURC quote for 10 XLM', detail: quote ? `${quote.receive} EURC` : 'no route' })
    expect(quote === null || Number(quote.receive) < 0.01).toBe(true)
  })

  it('issues a USDT-style token and moves it between wallets', async () => {
    ok(await stellarService.changeTrust({ sourceSecret: alice.secret(), code: 'USDT', issuer: USDT.issuer }), 'alice adds USDT (test issuer)')
    ok(await stellarService.submitPayment({ sourceSecret: tether.secret(), destination: alice.publicKey(), amount: '100', assetCode: 'USDT', assetIssuer: USDT.issuer }), 'issuer sends alice 100 USDT')
    expect(await tokenBalance(alice.publicKey(), USDT)).toBe('100.0000000')
  })

  it('sends XLM, USDC and USDT to another wallet', async () => {
    for (const a of [USDC, USDT]) ok(await stellarService.changeTrust({ sourceSecret: bob.secret(), code: a.code, issuer: a.issuer }), `bob adds ${a.code}`)
    const bobXlm = (await stellarService.getBalanceStrict(bob.publicKey())).xlm
    ok(await stellarService.submitPayment({ sourceSecret: alice.secret(), destination: bob.publicKey(), amount: '3' }), 'alice sends bob 3 XLM')
    ok(await stellarService.submitPayment({ sourceSecret: alice.secret(), destination: bob.publicKey(), amount: '2.5', assetCode: 'USDC', assetIssuer: USDC.issuer, memo: 'noir usdc' }), 'alice sends bob 2.5 USDC (memo)')
    ok(await stellarService.submitPayment({ sourceSecret: alice.secret(), destination: bob.publicKey(), amount: '25', assetCode: 'USDT', assetIssuer: USDT.issuer }), 'alice sends bob 25 USDT')
    expect((await stellarService.getBalanceStrict(bob.publicKey())).xlm).toBeCloseTo(bobXlm + 3, 4)
    expect(await tokenBalance(bob.publicKey(), USDC)).toBe('2.5000000')
    expect(await tokenBalance(bob.publicKey(), USDT)).toBe('25.0000000')
  })

  it('knows a wallet without the trustline cannot receive a token, and the network refuses it', async () => {
    expect(await stellarService.acceptsToken(carol.publicKey(), 'USDC', USDC.issuer)).toBe('no_trustline')
    const r = await stellarService.submitPayment({ sourceSecret: alice.secret(), destination: carol.publicKey(), amount: '1', assetCode: 'USDC', assetIssuer: USDC.issuer })
    expect((r as any).error).toMatch(/hasn’t added this token/)
    record({ step: 'USDC to a wallet without a USDC trustline refused', detail: (r as any).error })
  })

  afterAll(() => {
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
    const file = path.resolve(__dirname, `../../deploy-evidence/tokens-testnet-${ts}.md`)
    const rows = steps.map((s, i) => `| ${i + 1} | ${s.step}${s.detail ? ` — ${s.detail}` : ''} | ${s.hash ? `[\`${s.hash.slice(0, 12)}…\`](${EXPLORER}/tx/${s.hash})` : ''} |`)
    writeFileSync(file, [
      '# Tokens on Testnet: swaps and transfers (app code)', '',
      `- **Date (UTC):** ${ts}`,
      `- **USDC:** Circle Testnet \`${USDC.issuer}\``,
      '- **USDT:** a test token from a throwaway issuer (Tether issues no Testnet USDT on Stellar); same asset type, same code path', '',
      '| # | Step | Transaction |', '|---|------|-------------|', ...rows, '',
    ].join('\n'))
    console.log(`[tokens] evidence written: ${file}`)
  })
})
