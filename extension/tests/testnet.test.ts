/**
 * Live Testnet run of everything the popup can do with a card, through the
 * same Noir class the service worker uses: link → fund escrow → withdraw →
 * top up agent → change policy → pay → unlink, for XLM and USDC cards. Opt-in, it needs the network:
 *   npm run test:testnet
 */
import { describe, expect, it } from 'vitest'
import { generateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { deriveAgent, deriveFromSeed, seedOf } from '../src/shared/hd'
import { Noir, deviceHashOf, fromStroops } from '../src/shared/noir'
import { assetOf, tokenOf } from '../src/shared/tokens'

const live = process.env.NOIR_TESTNET === '1'
const friendbot = async (a: string) => {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${a}`)
  if (!r.ok) throw new Error(`friendbot ${r.status}`)
}
const randomUid = () => `04:${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join(':')}`
/** Buys Testnet USDC on Stellar's own exchange; the trustline must exist. */
async function swapToUsdc(kp: Keypair, xlm: string) {
  const horizon = new Horizon.Server('https://horizon-testnet.stellar.org')
  const best = (await horizon.strictSendPaths(Asset.native(), xlm, [assetOf('USDC')]).call()).records.sort((a, b) => Number(b.destination_amount) - Number(a.destination_amount))[0]
  const tx = new TransactionBuilder(await horizon.loadAccount(kp.publicKey()), { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(), sendAmount: xlm, destination: kp.publicKey(), destAsset: assetOf('USDC'), destMin: (Number(best.destination_amount) * 0.9).toFixed(7),
      path: best.path.map((p) => (p.asset_type === 'native' ? Asset.native() : new Asset(p.asset_code, p.asset_issuer))),
    })).setTimeout(120).build()
  tx.sign(kp)
  return (await horizon.submitTransaction(tx)).hash
}
const log = (k: string, v: unknown) => console.log(`  ${k}: ${v}`)

describe.skipIf(!live)('Testnet card lifecycle', () => {
  it('links, funds, withdraws, tops up, re-policies, pays and unlinks a card', async () => {
    const noir = new Noir('TESTNET')
    const seed = await seedOf(generateMnemonic(wordlist, 128))
    const wallet = await deriveFromSeed(seed, [44, 148, 0])
    const me = wallet.publicKey()
    await friendbot(me)
    log('wallet', me)

    // A random 7-byte NTAG213-style UID, as the popup would type or scan it.
    const uid = `04:${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join(':')}`
    const deviceHash = await deviceHashOf(uid)
    log('uid', uid)

    const linked = await noir.link({ wallet, seed, deviceHash, unit: 'XLM', perPayment: 50, daily: 0, expiryDays: 0 })
    expect(linked.alreadyLinked).toBe(false)
    expect(linked.agent).toBe((await deriveAgent(seed, 2)).publicKey())
    let card = await noir.card(deviceHash, me)
    expect(card.active).toBe(true)
    expect(card.policy?.maxAmount).toBe(500_000_000n)
    log('linked, agent', linked.agent)

    // Linking again is a no-op, not a second agent.
    expect((await noir.link({ wallet, seed, deviceHash })).alreadyLinked).toBe(true)

    log('fund escrow', await noir.fundEscrow(wallet, deviceHash, 5))
    log('withdraw', await noir.withdrawEscrow(wallet, deviceHash, 2))
    expect(fromStroops((await noir.card(deviceHash, me)).escrow)).toBe(3)
    await expect(noir.withdrawEscrow(wallet, deviceHash, 10)).rejects.toThrow(/Only 3 XLM/)

    log('top up agent', await noir.topUpAgent(wallet, linked.agent, 3))
    expect((await noir.account(linked.agent)).xlm).toBe(3)

    log('set policy', await noir.setPolicy(wallet, deviceHash, 25, 7))
    card = await noir.card(deviceHash, me)
    expect(card.policy?.maxAmount).toBe(250_000_000n)
    expect(card.policy?.agent).toBe(linked.agent)
    expect(card.policy!.expiresAt! > new Date()).toBe(true)

    // The next card would get the next agent key: 2 is this card's, and its account exists.
    expect((await noir.allocateAgent(seed, me)).index).toBe(3)

    const stranger = Keypair.random().publicKey()
    log('pay (opens account)', await noir.pay(wallet, stranger, 1.5, 'noir test'))
    expect((await noir.account(stranger)).xlm).toBe(1.5)

    const before = (await noir.account(me)).xlm
    const r = await noir.unlink(wallet, deviceHash, await deriveAgent(seed, 2))
    log('unlink', JSON.stringify(r))
    expect(r.escrowReturned).toBe(3)
    expect(r.agentSwept).toBeGreaterThan(1.9)
    expect((await noir.ownership(deviceHash, me)).status).toBe('free')
    expect(await noir.policy(deviceHash)).toBeNull()
    expect((await noir.account(me)).xlm).toBeGreaterThan(before + 4.8)
    expect(await noir.cards(me)).toEqual([])
  }, 300_000)

  it('XLM card: charge your own card, pay a merchant by card, merchant claims', async () => {
    const noir = new Noir('TESTNET')
    const seed = await seedOf(generateMnemonic(wordlist, 128))
    const wallet = await deriveFromSeed(seed, [44, 148, 0])
    const me = wallet.publicKey()
    const merchant = Keypair.random()
    await Promise.all([friendbot(me), friendbot(merchant.publicKey())])
    const deviceHash = await deviceHashOf(randomUid())
    const { agent } = await noir.link({ wallet, seed, deviceHash, unit: 'XLM', perPayment: 5, daily: 0, expiryDays: 0 })
    const agentKp = await deriveAgent(seed, 2)
    expect(agent).toBe(agentKp.publicKey())

    // Every refusal gives its reason before anything is signed.
    expect(await noir.tapCheck(deviceHash, agent, 1, 'USDC')).toMatch(/pays in XLM, not USDC/)
    expect(await noir.tapCheck(deviceHash, agent, 1, 'XLM')).toMatch(/tap balance only holds 0 XLM/)
    log('fund escrow', await noir.fundEscrow(wallet, deviceHash, 10))
    // Open the agent with only its 1 XLM minimum balance: nothing is left for the network fee.
    log('open agent', await noir.topUpAgent(wallet, agent, 1))
    expect(await noir.tapCheck(deviceHash, agent, 3, 'XLM')).toMatch(/agent needs up to [\d.]+ XLM .* Add XLM for fees/)
    const fee = await noir.tapFee(deviceHash, agent, 3, tokenOf('XLM'))
    log('first payment fee (max XLM)', fee)
    log('top up agent', await noir.topUpAgent(wallet, agent, Math.ceil(fee * 2.5) + 5))
    expect(await noir.tapCheck(deviceHash, agent, 6, 'XLM')).toMatch(/limit of 5 XLM/)

    // Charging is checked against its own fee, not the costlier new-merchant one.
    const chargeFee = await noir.tapFee(deviceHash, agent, 3, tokenOf('XLM'), { kind: 'pay', address: me })
    log('charge fee (max XLM)', chargeFee)
    expect(chargeFee).toBeLessThan(fee)
    const before = (await noir.account(me)).xlm
    log('charge', await noir.charge(wallet, agentKp, deviceHash, 3, 'XLM'))
    expect((await noir.account(me)).xlm).toBeCloseTo(before + 3, 5)
    expect(fromStroops((await noir.card(deviceHash, me)).escrow)).toBe(7)

    log('pay by card', await noir.authorize(agentKp, deviceHash, merchant.publicKey(), 4, 'XLM'))
    expect(await noir.pendingClaims(merchant.publicKey())).toEqual([{ unit: 'XLM', amount: 4 }])
    const claimed = await noir.claim(merchant, 'XLM')
    log('merchant claim', claimed.hash)
    expect(claimed).toMatchObject({ amount: 4, unit: 'XLM', left: 0 })
    await expect(noir.claim(merchant, 'XLM')).rejects.toThrow(/No XLM is waiting/)

    // Send to card: the merchant tapping this card pays its owner.
    expect(await noir.cardRecipient(deviceHash, merchant.publicKey())).toEqual({ address: me, mine: false })
    expect(await noir.cardRecipient(deviceHash, me)).toEqual({ address: agent, mine: true })

    const r = await noir.unlink(wallet, deviceHash, agentKp)
    log('unlink', JSON.stringify(r))
    expect(r).toMatchObject({ escrowReturned: 3, token: 'XLM' })
  }, 300_000)

  it('USDC card (the default): fund, withdraw, charge, pay, claim and unlink in USDC', async () => {
    const noir = new Noir('TESTNET')
    const seed = await seedOf(generateMnemonic(wordlist, 128))
    const wallet = await deriveFromSeed(seed, [44, 148, 0])
    const me = wallet.publicKey()
    const merchant = Keypair.random()
    const usdc = async (a: string) => noir.available(a, 'USDC')
    await Promise.all([friendbot(me), friendbot(merchant.publicKey())])
    const deviceHash = await deviceHashOf(randomUid())
    await noir.link({ wallet, seed, deviceHash })
    const agentKp = await deriveAgent(seed, 2)
    const agent = agentKp.publicKey()
    const card = await noir.card(deviceHash, me)
    expect(card.token.unit).toBe('USDC')
    expect(card.policy).toMatchObject({ asset: tokenOf('USDC').contract, maxAmount: 1_000_000_000n, periodCap: 5_000_000_000n })

    await expect(noir.fundEscrow(wallet, deviceHash, 5)).rejects.toThrow(/doesn’t hold USDC yet/)
    log('add USDC', await noir.addUsdc(wallet))
    await expect(noir.fundEscrow(wallet, deviceHash, 5)).rejects.toThrow(/Not enough USDC/)
    log('swap XLM to USDC', await swapToUsdc(wallet, '50'))
    const start = (await usdc(me))!
    log('fund', await noir.fundEscrow(wallet, deviceHash, 5, tokenOf('USDC').contract))
    log('withdraw', await noir.withdrawEscrow(wallet, deviceHash, 1))
    expect(start - (await usdc(me))!).toBeCloseTo(4, 6)

    expect(await noir.tapCheck(deviceHash, agent, 1, 'XLM')).toMatch(/pays in USDC, not XLM/)
    log('first payment fee (max XLM), agent not opened', await noir.tapFee(deviceHash, agent, 1, tokenOf('USDC')))
    // The agent account doesn't exist yet: Friendbot opens it.
    log('charge', await noir.charge(wallet, agentKp, deviceHash, 1, 'USDC'))
    expect(start - (await usdc(me))!).toBeCloseTo(3, 6)
    expect((await noir.leftToday(deviceHash, agent))?.amount).toBe(499)

    log('pay by card', await noir.authorize(agentKp, deviceHash, merchant.publicKey(), 1, 'USDC'))
    expect(await noir.pendingClaims(merchant.publicKey())).toEqual([{ unit: 'USDC', amount: 1 }])
    // The merchant has no trustline: claiming adds it.
    expect(await usdc(merchant.publicKey())).toBeNull()
    log('merchant claim', (await noir.claim(merchant, 'USDC')).hash)
    expect(await usdc(merchant.publicKey())).toBe(1)

    const r = await noir.unlink(wallet, deviceHash, agentKp)
    log('unlink', JSON.stringify(r))
    expect(r).toMatchObject({ escrowReturned: 2, token: 'USDC' })
    expect(start - (await usdc(me))!).toBeCloseTo(1, 6)
    expect((await noir.ownership(deviceHash, me)).status).toBe('free')
  }, 400_000)
})

describe.skipIf(!live)('Testnet: Send to a smart wallet (C…)', () => {
  it('quotes the fee, pays a contract account through the XLM contract and refuses a memo', async () => {
    const noir = new Noir('TESTNET')
    const me = Keypair.random()
    await friendbot(me.publicKey())
    const to = noir.client.contracts.deviceRegistry // any contract address; this one certainly exists
    const fee = await noir.contractFeeXlm(me.publicKey(), to, 0.0000001)
    expect(fee).not.toBeNull()
    expect(fee!).toBeGreaterThan(0.00001)
    log('smart-wallet fee', `${fee} XLM`)
    const hash = await noir.pay(me, to, 0.0000001)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    log('paid a contract account', hash)
    await expect(noir.pay(me, to, 0.0000001, 'invoice 42')).rejects.toThrow(/don’t use memos/)
    await expect(new Noir('PUBLIC').payContract(me, to, 1)).rejects.toThrow(/Testnet for now/)
  }, 180_000)
})
