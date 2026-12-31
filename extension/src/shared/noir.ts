/**
 * Everything the Noir app does with a card, for the extension: link a tag to
 * the wallet with its own agent key and policy, fund and withdraw its escrow,
 * top up its agent, change the policy, and unlink it without stranding funds.
 * Every card amount is in the card's own token (tokens.ts), USDC by default;
 * the agent's own account only holds XLM for network fees.
 * Also plain XLM payments. Mirrors frontend/src/domain/x402.ts so a card
 * linked here and one linked on the phone are the same thing on-chain.
 *
 * Runs in the service worker (keys never reach the popup) and in Node tests.
 */
import {
  Account, Address, Asset, BASE_FEE, Contract, Horizon, Keypair, Memo, Operation, StrKey, TransactionBuilder,
  nativeToScVal, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk'
import {
  NoirAgentClient, deviceHashScVal, parseContractError, toCall, toHex,
  type NoirContracts, type NoirOperation,
} from '@noirx402/agent-sdk'
import { AGENT_SCAN, deriveAgent } from './hd'
import { NETWORKS, type NetworkId } from './networks'
import { RequestedCallError, assertRequestedCall } from './requestedCall'
import {
  CARD_LIMITS, DEFAULT_UNIT, UNITS, USDC_ISSUER, assetOf, money, pickCardToken, tokenInfo, tokenOf, wrongUnit, type CardToken, type Unit,
} from './tokens'

// ── Account rules (frontend/src/lib/stellarAccount.ts) ──────────────

export const BASE_RESERVE_XLM = 0.5
export const FEE_XLM = 0.00001
/** createAccount must send at least the new account's minimum balance. */
export const MIN_CREATE_XLM = 1
export const MEMO_MAX_BYTES = 28
/** Reserve one more trustline locks, plus its fee. */
export const TRUSTLINE_XLM = 0.5
export const minimumBalance = (subentries = 0) => (2 + Math.max(0, subentries)) * BASE_RESERVE_XLM
export const spendable = (xlm: number, subentries = 0, fee = FEE_XLM) => Math.max(0, xlm - minimumBalance(subentries) - fee)
export const isAddress = (a: string) => StrKey.isValidEd25519PublicKey(a.trim())
/**
 * A contract account (C…): a smart wallet whose own contract decides who may
 * spend from it, like passkey and post-quantum (ML-DSA, CAP-87) wallets.
 */
export const isContractAccount = (a: string) => StrKey.isValidContract(a.trim())
/** Who Send can pay: a classic account (G…) or a smart wallet (C…). */
export const isPayee = (a: string) => isAddress(a) || isContractAccount(a)
export const memoOk = (m: string) => new TextEncoder().encode(m).length <= MEMO_MAX_BYTES

/** 12.5 → '12.5'; never more than the 7 decimals Stellar stores. */
export function toAmount(xlm: number): string {
  return xlm.toFixed(7).replace(/0+$/, '').replace(/\.$/, '')
}
export const toStroops = (xlm: number) => BigInt(Math.round(xlm * 1e7))
export const fromStroops = (s: bigint) => Number(s) / 1e7

/** Parse a user-typed amount in any token: positive, at most 7 decimals. */
export function parseAmount(raw: string): number {
  const s = raw.trim()
  if (!/^\d+(\.\d{1,7})?$/.test(s) || Number(s) <= 0) throw new Error('Enter an amount greater than zero, up to 7 decimals.')
  return Number(s)
}

// ── Cards ───────────────────────────────────────────────────────────

/**
 * A tag UID the way the app hashes it: uppercase hex, no separators
 * (react-native-nfc-manager's bytesToHex). Accepts what NFC tools show,
 * e.g. "04:a2:b3:c4:d5:e6:80", which is also Web NFC's serialNumber.
 */
export function normalizeUid(raw: string): string {
  const hex = raw.replace(/[\s:-]/g, '').toUpperCase()
  if (!/^[0-9A-F]+$/.test(hex) || hex.length % 2 || hex.length < 8 || hex.length > 20) {
    throw new Error('A card UID is 4 to 10 bytes of hex, like 04:A2:B3:C4:D5:E6:80.')
  }
  return hex
}

/**
 * How a USB card reader in keyboard mode types a UID. Most type hex; some
 * type it as one decimal number, and some of those reverse the bytes first.
 */
export type ReaderFormat = 'hex' | 'dec' | 'dec-rev'

/** The UID a reader typed, as normalizeUid would give it. */
export function uidFromReader(raw: string, format: ReaderFormat = 'hex'): string {
  if (format === 'hex') return normalizeUid(raw)
  const s = raw.trim()
  if (!/^\d{1,25}$/.test(s)) throw new Error('This reader is set to decimal, but it typed something else. Change the reader format in Settings.')
  let hex = BigInt(s).toString(16).toUpperCase()
  // 4-byte (classic) or 7-byte (NTAG213) UIDs; anything longer keeps whole bytes.
  const bytes = hex.length <= 8 ? 4 : hex.length <= 14 ? 7 : Math.ceil(hex.length / 2)
  hex = hex.padStart(bytes * 2, '0')
  if (format === 'dec-rev') hex = hex.match(/../g)!.reverse().join('')
  return normalizeUid(hex)
}

/** SHA-256 of the UID — the device hash the contracts know the card by. */
export async function deviceHashOf(uid: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeUid(uid))))
}

export type Ownership =
  | { status: 'free' }
  | { status: 'mine' | 'other'; owner: string; agent: string; active: boolean; createdAt: Date | null }

export interface Policy { agent: string; /** Token contract the limits are in. */ asset: string; maxAmount: bigint; expiresAt: Date | null; periodSecs: number; periodCap: bigint }

export const DAY_SECS = 86_400

/** Contract-ready policy from UI choices; mirrors register_agent's validation. Amounts are in the card's token; 0 = no limit. */
export function buildPolicy(perPayment: number, expiryDays: number, daily = 0, now = Date.now()): {
  maxAmount: bigint; expiresAt: Date | null; periodSecs: number; periodCap: bigint
} {
  if (!Number.isFinite(perPayment) || perPayment < 0) throw new Error('The per-payment limit must be zero or more.')
  if (!Number.isFinite(expiryDays) || expiryDays < 0) throw new Error('Expiry must be zero or more days.')
  if (!Number.isFinite(daily) || daily < 0) throw new Error('The daily limit must be zero or more.')
  if (daily > 0 && perPayment > daily) throw new Error('The per-payment limit can’t be more than the daily limit.')
  return {
    maxAmount: toStroops(perPayment),
    expiresAt: expiryDays === 0 ? null : new Date(now + Math.round(expiryDays * 86_400) * 1000),
    periodSecs: daily > 0 ? DAY_SECS : 0,
    periodCap: toStroops(daily),
  }
}

export interface CardSummary {
  deviceHash: string
  agent: string
  policy: Policy | null
  /** The tap balance, in `token`. */
  escrow: bigint
  /** What the card spends (tokens.ts pickCardToken). */
  token: CardToken
  /** False when the balance on this tag belongs to a previous owner, who alone can take it out. */
  escrowMine: boolean
  active: boolean
  createdAt: Date | null
}

/** USDC in a balance list, or null without a trustline for it. */
export const usdcOf = (tokens: TokenBalance[]): number | null =>
  tokens.find((t) => t.code === 'USDC' && t.issuer === USDC_ISSUER)?.amount ?? null

/** Where a tap's money goes: straight to an address, or pending for a merchant to claim. */
export interface TapTo { kind: 'pay' | 'authorize'; address: string }

export interface TokenBalance { code: string; issuer: string; amount: number }

const FRIENDBOT = 'https://friendbot.stellar.org/?addr='
/** Stellar never answered: the transaction may still go through, so a retry could pay twice. */
export const UNCONFIRMED = 'may still go through'
const unconfirmed = (hash: string) => new Error(`Stellar hasn’t answered yet, so this ${UNCONFIRMED}. Check Activity and your balances before trying again. Transaction ${hash}`)

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

/** Refuses when the card's agent isn't the one the user was shown. */
export function assertShownAgent(agent: string, shown?: string): void {
  if (shown && shown !== agent) throw new Error(`This card now uses agent ${short(agent)}, not ${short(shown)}. Nothing was changed. Open the card again.`)
}

export class Noir {
  readonly client: NoirAgentClient
  readonly horizon: Horizon.Server
  readonly network: NetworkId

  constructor(network: NetworkId = 'TESTNET') {
    this.network = network
    this.client = new NoirAgentClient()
    this.horizon = new Horizon.Server(NETWORKS[network].horizonUrl)
  }

  get passphrase() { return NETWORKS[this.network].passphrase }

  private requireTestnet() {
    if (this.network !== 'TESTNET') throw new Error('Noir cards run on Testnet. Switch Noir to Testnet first.')
  }

  // ── Reads ─────────────────────────────────────────────────────────

  async account(address: string): Promise<{ exists: boolean; xlm: number; subentries: number; tokens: TokenBalance[] }> {
    const res = await fetch(`${NETWORKS[this.network].horizonUrl}/accounts/${address}`)
    if (res.status === 404) return { exists: false, xlm: 0, subentries: 0, tokens: [] }
    if (!res.ok) throw new Error(`Horizon answered ${res.status}.`)
    const a = (await res.json()) as {
      subentry_count: number
      balances: { asset_type: string; balance: string; asset_code?: string; asset_issuer?: string; selling_liabilities?: string }[]
    }
    return {
      exists: true, xlm: Number(a.balances.find((b) => b.asset_type === 'native')?.balance ?? 0), subentries: a.subentry_count,
      tokens: a.balances.filter((b) => b.asset_code && b.asset_issuer)
        .map((b) => ({ code: b.asset_code!, issuer: b.asset_issuer!, amount: Number(b.balance) - Number(b.selling_liabilities ?? 0) })),
    }
  }

  /** What `wallet` can move into a card holding `unit`; null when it has no trustline for it. */
  async available(wallet: string, unit: Unit): Promise<number | null> {
    const a = await this.account(wallet)
    return unit === 'XLM' ? spendable(a.xlm, a.subentries) : usdcOf(a.tokens)
  }

  private async read(contract: keyof NoirContracts, method: string, args: xdr.ScVal[], nullOn: string[] = []): Promise<xdr.ScVal | null> {
    // Reads need a source account in the envelope but not on the ledger.
    const source = new Account(Keypair.random().publicKey(), '0')
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: this.client.config.networkPassphrase })
      .addOperation(new Contract(this.client.contracts[contract]).call(method, ...args))
      .setTimeout(30).build()
    const sim = await this.client.server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim)) {
      const err = parseContractError(contract, method, sim.error)
      if (err && nullOn.includes(err.errorName)) return null
      throw err ?? new Error(`${contract}.${method} failed: ${sim.error}`)
    }
    return sim.result?.retval ?? null
  }

  async ownership(deviceHash: string, wallet: string): Promise<Ownership> {
    const d = await this.client.getDevice(deviceHash)
    if (!d) return { status: 'free' }
    return { status: d.owner === wallet ? 'mine' : 'other', ...d }
  }

  async policy(deviceHash: string): Promise<Policy | null> {
    const p = await this.client.getPolicy(deviceHash)
    return p && { agent: p.agent, asset: p.asset, maxAmount: p.maxAmount, expiresAt: p.expiresAt, periodSecs: p.periodSecs, periodCap: p.periodCap }
  }

  /** What the card can still spend before its daily window resets, in its policy's token, or null with no daily limit. */
  async leftToday(deviceHash: string, agent: string): Promise<{ amount: number; resetsAt: Date } | null> {
    const r = await this.client.getPeriodRemaining(deviceHash, agent)
    return r.remaining === null || !r.resetsAt ? null : { amount: fromStroops(r.remaining), resetsAt: r.resetsAt }
  }

  /**
   * Freeze: revoke the card's agent so the next tap fails on-chain. Funds
   * stay in escrow; set a policy again to unfreeze, or unlink to take them out.
   */
  async freeze(wallet: Keypair, deviceHash: string) {
    this.requireTestnet()
    await this.requireMine(deviceHash, wallet.publicKey())
    if (!(await this.policy(deviceHash))) throw new Error('This card is already frozen: no agent can pay from it.')
    return this.op(wallet, { kind: 'revokeAgent', deviceHash })
  }

  /**
   * A card as the chain has it. Any failed read throws: a missing answer must
   * never pass for an empty balance, "no limit" or the wrong token.
   */
  async card(deviceHash: string, wallet: string): Promise<CardSummary> {
    const [own, policy, escrow, escrowToken] = await Promise.all([
      this.ownership(deviceHash, wallet), this.policy(deviceHash), this.client.getEscrowBalance(deviceHash), this.client.getEscrowToken(deviceHash),
    ])
    const info = own.status === 'free' ? null : own
    return {
      deviceHash, agent: policy?.agent ?? info?.agent ?? '', policy, escrow,
      token: pickCardToken({ escrowToken, escrow, policyAsset: policy?.asset ?? null }),
      escrowMine: escrow === 0n || (await this.escrowOwner(deviceHash)) === wallet,
      active: info?.active ?? false, createdAt: info?.createdAt ?? null,
    }
  }

  /** The only address that can take a tag's tap balance out: its owner when it was funded. */
  async escrowOwner(deviceHash: string): Promise<string | null> {
    const v = await this.read('paymentEscrow', 'escrow_owner', [deviceHashScVal(deviceHash)])
    const owner = v ? scValToNative(v) : null
    return owner == null ? null : String(owner)
  }

  /** The token a card spends right now. */
  async cardToken(deviceHash: string): Promise<CardToken> {
    const [escrow, escrowToken, policy] = await Promise.all([
      this.client.getEscrowBalance(deviceHash), this.client.getEscrowToken(deviceHash), this.policy(deviceHash),
    ])
    return pickCardToken({ escrowToken, escrow, policyAsset: policy?.asset ?? null })
  }

  /** The wallet's cards with what the Cards and Agents screens show. */
  async cards(wallet: string): Promise<CardSummary[]> {
    this.requireTestnet()
    return Promise.all((await this.client.listDevices(wallet)).map((h) => this.card(h, wallet)))
  }

  /**
   * The first agent index nobody uses: not an agent of one of this wallet's
   * cards, not an account that already exists (a retired agent keeps its
   * reserve), not retired here. Stays inside the range the app scans, so the
   * phone rebuilds the agent from the seed.
   */
  async allocateAgent(seed: Uint8Array, wallet: string, retired: number[] = []): Promise<{ index: number; kp: Keypair }> {
    const used = new Set((await this.cards(wallet)).map((c) => c.agent))
    for (let i = 2; i <= AGENT_SCAN; i++) {
      if (retired.includes(i)) continue
      const kp = await deriveAgent(seed, i)
      if (used.has(kp.publicKey())) continue
      if ((await this.account(kp.publicKey())).exists) continue
      return { index: i, kp }
    }
    throw new Error(`All ${AGENT_SCAN - 1} agent keys of this wallet are in use.`)
  }

  // ── Writes ────────────────────────────────────────────────────────

  /** Build and simulate a contract call from `source`; the result carries its full fee. */
  private async prepare(source: string, contract: keyof NoirContracts, method: string, args: xdr.ScVal[]) {
    const account = await this.client.server.getAccount(source)
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.client.config.networkPassphrase })
      .addOperation(new Contract(this.client.contracts[contract]).call(method, ...args))
      .setTimeout(300).build()
    let prepared
    try {
      prepared = await this.client.server.prepareTransaction(tx)
    } catch (e) {
      throw parseContractError(contract, method, String((e as Error)?.message ?? e)) ?? e
    }
    assertRequestedCall(prepared, { contractId: this.client.contracts[contract], method, args }, source)
    return prepared
  }

  /**
   * Soroban fees include rent for the entries a call creates, and can be more
   * than an account holds above its reserve (a card's first payment most of
   * all). Says so plainly instead of txInsufficientBalance. `spend` is XLM the
   * call itself moves out of `source`.
   */
  private async feeShortfall(source: string, fee: number, payer: string, spend = 0): Promise<string | null> {
    const a = await this.account(source)
    const have = spendable(a.xlm, a.subentries, 0)
    if (have >= fee + spend) return null
    return `${payer} needs up to ${fee.toFixed(2)} XLM for this transaction’s network fee${spend ? ` on top of the ${money(spend, 'XLM')}` : ''} but has ${have.toFixed(2)} XLM above its reserve. Stellar gives back what it doesn’t use.`
  }

  /** Build, simulate, sign as `kp` and wait for a contract call. */
  async invoke(kp: Keypair, contract: keyof NoirContracts, method: string, args: xdr.ScVal[], payer = 'Your wallet', spend = 0): Promise<string> {
    const prepared = await this.prepare(kp.publicKey(), contract, method, args)
    const lacking = await this.feeShortfall(kp.publicKey(), Number(prepared.fee) / 1e7, payer, spend)
    if (lacking) throw new Error(lacking)
    prepared.sign(kp)
    try {
      return await this.client.submit(prepared.toXDR())
    } catch (e) {
      // Everything after submission that isn't a refusal leaves the outcome open.
      if (/rejected by the network|failed on-chain/.test(String((e as Error)?.message))) throw e
      throw unconfirmed(prepared.hash().toString('hex'))
    }
  }

  private op(kp: Keypair, op: NoirOperation, payer?: string, spend?: number) {
    const { contract, method, args } = toCall(kp.publicKey(), op)
    return this.invoke(kp, contract, method, args, payer, spend)
  }

  private async requireMine(deviceHash: string, wallet: string) {
    const own = await this.ownership(deviceHash, wallet)
    if (own.status === 'other') throw new Error(`This card is linked to another wallet (${short(own.owner)}).`)
    if (own.status === 'free') throw new Error('This card is not linked to your wallet.')
    return own
  }

  private async requireSpendable(wallet: string, xlm: number) {
    const a = await this.account(wallet)
    if (!a.exists) throw new Error('Your wallet is not on the network yet. Fund it first.')
    const can = spendable(a.xlm, a.subentries)
    if (xlm > can) throw new Error(`Not enough XLM: ${can.toFixed(2)} XLM available after the network reserve.`)
  }

  /** Opens `wallet` to USDC (a trustline, 0.5 XLM of reserve) when it can't hold it yet. Null when nothing was needed. */
  async ensureTrustline(wallet: Keypair, token: CardToken): Promise<string | null> {
    if (token.unit !== 'USDC') return null
    const a = await this.account(wallet.publicKey())
    if (usdcOf(a.tokens) !== null) return null
    const have = spendable(a.xlm, a.subentries)
    if (have < TRUSTLINE_XLM) {
      throw new Error(`Your wallet can’t hold USDC yet. Adding it needs ${TRUSTLINE_XLM} XLM and you have ${money(have, 'XLM', 2)} available. Nothing was moved.`)
    }
    return this.submitClassic(wallet, [Operation.changeTrust({ asset: assetOf('USDC') })])
  }

  addUsdc(wallet: Keypair) {
    this.requireTestnet()
    return this.ensureTrustline(wallet, tokenOf('USDC'))
  }

  /**
   * Link a tag: device_registry.register with a fresh agent, then
   * agent_registry.register_agent with its policy. Resumes a link that
   * stopped between the two calls. Without choices it is a USDC card with the
   * app's default limits.
   */
  async link(p: { wallet: Keypair; seed: Uint8Array; deviceHash: string; unit?: Unit; perPayment?: number; expiryDays?: number; daily?: number; retired?: number[] }) {
    this.requireTestnet()
    const pub = p.wallet.publicKey()
    const unit = p.unit ?? DEFAULT_UNIT
    const policy = buildPolicy(p.perPayment ?? CARD_LIMITS[unit].perPayment, p.expiryDays ?? 0, p.daily ?? CARD_LIMITS[unit].daily)
    const own = await this.ownership(p.deviceHash, pub)
    if (own.status === 'other') throw new Error(`This card is already linked to another wallet (${short(own.owner)}).`)
    if (own.status === 'mine' && !own.active) throw new Error('This card was revoked. Unlink it, then link it again.')
    await this.requireSpendable(pub, 0.1)

    let agent: string
    if (own.status === 'mine') {
      agent = own.agent
      const listed = await this.policy(p.deviceHash)
      // Limits for another agent: the registry refuses this one, as on the first attempt.
      if (listed && listed.agent !== agent) throw parseContractError('agentRegistry', 'register_agent', 'Error(Contract, #3)')
      if (listed) return { deviceHash: p.deviceHash, agent, alreadyLinked: true }
    } else {
      agent = (await this.allocateAgent(p.seed, pub, p.retired)).kp.publicKey()
      await this.op(p.wallet, { kind: 'registerDevice', deviceHash: p.deviceHash, agent })
    }
    await this.op(p.wallet, { kind: 'registerAgent', deviceHash: p.deviceHash, agent, asset: tokenOf(unit).contract, ...policy })
    return { deviceHash: p.deviceHash, agent, alreadyLinked: false }
  }

  /**
   * Replace the policy: register_agent refuses to overwrite, so revoke first.
   * The card keeps its token unless `unit` names another, which an escrow
   * that still holds money refuses. `shown` is the agent the user was shown.
   */
  async setPolicy(wallet: Keypair, deviceHash: string, perPayment: number, expiryDays: number, daily = 0, unit?: Unit, shown?: string) {
    this.requireTestnet()
    const policy = buildPolicy(perPayment, expiryDays, daily)
    const own = await this.requireMine(deviceHash, wallet.publicKey())
    const c = await this.card(deviceHash, wallet.publicKey())
    const agent = c.agent || own.agent
    assertShownAgent(agent, shown)
    const token = unit ? tokenOf(unit) : c.token
    if (token.contract !== c.token.contract && c.escrow > 0n) {
      throw new Error(`This card holds ${c.token.label}. Withdraw its tap balance before switching it to ${token.label}. Nothing was changed.`)
    }
    if (c.policy) await this.op(wallet, { kind: 'revokeAgent', deviceHash })
    try {
      return await this.op(wallet, { kind: 'registerAgent', deviceHash, agent, asset: token.contract, ...policy })
    } catch (e) {
      if (!c.policy) throw e
      throw new Error(`The old limits are off but the new ones weren’t saved, so the card is frozen for now. Its tap balance is safe. Set the limits again to turn it on. (${(e as Error).message})`)
    }
  }

  /** The card's token, refusing when it isn't the one the user was shown. */
  private async shownToken(deviceHash: string, shown?: string): Promise<CardToken> {
    const token = await this.cardToken(deviceHash)
    if (shown && shown !== token.contract) throw new Error(`This card now uses ${token.label}, not ${tokenInfo(shown).label}. Nothing was moved. Open the card again.`)
    return token
  }

  /** Add to the tap balance, in the card's token. `shown` is the token the user agreed to. */
  async fundEscrow(wallet: Keypair, deviceHash: string, amount: number, shown?: string) {
    this.requireTestnet()
    // An escrow for a tag this wallet doesn't own could never be withdrawn.
    await this.requireMine(deviceHash, wallet.publicKey())
    const token = await this.shownToken(deviceHash, shown)
    if (!token.unit) throw new Error(`This card holds ${token.label}, a token Noir can’t add here.`)
    if (token.unit === 'XLM') {
      await this.requireSpendable(wallet.publicKey(), amount)
    } else {
      const have = await this.available(wallet.publicKey(), token.unit)
      if (have === null) throw new Error('Your wallet doesn’t hold USDC yet. Add USDC to your wallet and get some, then add it to the card.')
      if (amount > have) throw new Error(`Not enough USDC: your wallet has ${money(have, 'USDC')}.`)
    }
    return this.op(wallet, { kind: 'fundEscrow', deviceHash, token: token.contract, amount: toStroops(amount) }, undefined, token.unit === 'XLM' ? amount : 0)
  }

  async withdrawEscrow(wallet: Keypair, deviceHash: string, amount: number, shown?: string) {
    this.requireTestnet()
    const token = await this.shownToken(deviceHash, shown)
    const balance = await this.client.getEscrowBalance(deviceHash)
    if (toStroops(amount) > balance) throw new Error(`Only ${money(fromStroops(balance), token.label)} is in this card’s tap balance.`)
    await this.ensureTrustline(wallet, token)
    return this.op(wallet, { kind: 'defundEscrow', deviceHash, token: token.contract, amount: toStroops(amount) })
  }

  /** Send XLM to a card's agent account, for network fees only (creating it on the first top-up). */
  topUpAgent(wallet: Keypair, agent: string, xlm: number) {
    this.requireTestnet()
    return this.pay(wallet, agent, xlm)
  }

  // ── Tap to pay (payment_escrow.pay, or authorize → claim) ─────────

  /** Card payments waiting in payment_escrow for `merchant` to claim, one entry per token. */
  async pendingClaims(merchant: string): Promise<{ unit: Unit; amount: number }[]> {
    this.requireTestnet()
    const all = await Promise.all(UNITS.map(async (unit) =>
      ({ unit, amount: fromStroops(await this.client.getPendingBalance(merchant, tokenOf(unit).contract)) })))
    return all.filter((p) => p.amount > 0)
  }

  /**
   * The most XLM Stellar could take from the agent for a payment, from a
   * simulation of that payment. It varies a lot (25 to 157 XLM on Testnet in
   * one evening), so it is never a fixed number. Needs no agent account;
   * throws when the payment itself would be refused. Without `to` it is the
   * costliest case: a merchant nobody has paid yet.
   */
  async tapFee(deviceHash: string, agent: string, amount: number, token: CardToken, to?: TapTo): Promise<number> {
    let { kind, address } = to ?? { kind: 'authorize' as const, address: Keypair.random().publicKey() }
    // Without a trustline the transfer can't be simulated; the token's issuer always can receive, at about the same fee.
    if (kind === 'pay' && token.unit === 'USDC' && usdcOf((await this.account(address)).tokens) === null) address = USDC_ISSUER
    const { contract, method, args } = toCall(agent, this.tapOp(kind, deviceHash, address, amount, token))
    const tx = new TransactionBuilder(new Account(agent, '0'), { fee: BASE_FEE, networkPassphrase: this.client.config.networkPassphrase })
      .addOperation(new Contract(this.client.contracts[contract]).call(method, ...args))
      .setTimeout(300).build()
    const sim = await this.client.server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim)) throw parseContractError(contract, method, sim.error) ?? new Error(`${contract}.${method} failed: ${sim.error}`)
    return Number(rpc.assembleTransaction(tx, sim).build().fee) / 1e7
  }

  /**
   * Why a tap for `amount` of `unit` from this card would be refused, checked
   * before anything is signed: the card's token, the contract's own
   * check_payment, the tap balance, and the agent account that pays the
   * network fee. A new agent account is opened by Friendbot, as in the app.
   */
  async tapCheck(deviceHash: string, agent: string, amount: number, unit: Unit, to?: TapTo): Promise<string | null> {
    const [token, policy] = await Promise.all([this.cardToken(deviceHash), this.policy(deviceHash)])
    if (!policy) return 'This card is frozen or not set up, so it can’t pay. Open the card and set its limits.'
    const wrong = wrongUnit(token, unit)
    if (wrong) return wrong
    const show = (units: bigint) => money(fromStroops(units), token.label)
    const check = await this.client.checkPayment({ deviceHash, agent, asset: token.contract, amount: toStroops(amount) })
    if (!check.ok) {
      switch (check.reason) {
        case 'no_agent': return 'This card has no agent authorized to pay. Finish linking it first.'
        case 'wrong_agent': return 'This card’s limits name a different agent.'
        case 'wrong_asset': return `This card holds ${token.label} but its limits are set in ${tokenInfo(policy.asset).label}. Edit its limits first.`
        case 'invalid_amount': return 'Enter an amount greater than zero.'
        case 'over_limit': return `Over this card’s limit of ${show(policy.maxAmount)} per payment.`
        case 'over_period_cap': {
          const left = await this.leftToday(deviceHash, agent)
          return `Over this card’s daily limit of ${show(policy.periodCap)}${left ? ` (${money(left.amount, token.label)} left until ${left.resetsAt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })})` : ''}.`
        }
        case 'expired': return 'This card’s limits have expired. Edit them to renew it.'
        case 'insufficient_escrow':
          return `This card’s tap balance only holds ${show(await this.client.getEscrowBalance(deviceHash))}. Add ${token.label} to the card first.`
      }
    }
    let fee: number
    try {
      fee = await this.tapFee(deviceHash, agent, amount, token, to)
    } catch (e) {
      if (/NotDeviceOwner/.test(String(e))) return 'The tap balance on this tag belongs to its previous owner, so it can’t be spent.'
      throw e
    }
    if (!(await this.account(agent)).exists && !(await fetch(FRIENDBOT + agent).then((r) => r.ok, () => false))) {
      return `The card’s agent needs up to ${fee.toFixed(2)} XLM for network fees and its account isn’t open yet. Add XLM for fees on its agent page. The tap balance wasn’t touched.`
    }
    const lacking = await this.feeShortfall(agent, fee, 'The card’s agent')
    return lacking && `${lacking} Add XLM for fees on its agent page. The tap balance wasn’t touched.`
  }

  /** The nonce only has to increase per (card, agent); milliseconds since epoch do. */
  private tapOp(kind: 'authorize' | 'pay', deviceHash: string, to: string, amount: number, token: CardToken): NoirOperation {
    const p = { deviceHash, asset: token.contract, amount: toStroops(amount), nonce: BigInt(Date.now()) }
    return kind === 'pay' ? { kind, recipient: to, ...p } : { kind, merchant: to, ...p }
  }

  /**
   * Pay a merchant by card: the card's agent signs payment_escrow.authorize,
   * moving `amount` from the card's tap balance to a pending payment for
   * `merchant`, within the policy agent_registry enforces.
   */
  async authorize(agentKp: Keypair, deviceHash: string, merchant: string, amount: number, unit: Unit): Promise<string> {
    this.requireTestnet()
    if (!isAddress(merchant)) throw new Error('That is not a Stellar address (G…).')
    const refused = await this.tapCheck(deviceHash, agentKp.publicKey(), amount, unit, { kind: 'authorize', address: merchant })
    if (refused) throw new Error(refused)
    return this.op(agentKp, this.tapOp('authorize', deviceHash, merchant, amount, tokenOf(unit)), 'The card’s agent')
  }

  /**
   * The merchant collects every pending payment in one token. The contract
   * pays at most 25 per call, so this repeats until none are left.
   */
  async claim(merchant: Keypair, unit: Unit): Promise<{ hash: string; amount: number; unit: Unit; left: number }> {
    this.requireTestnet()
    const token = tokenOf(unit)
    const pub = merchant.publicKey()
    const before = await this.client.getPendingBalance(pub, token.contract)
    if (before <= 0n) throw new Error(`No ${unit} is waiting to be claimed.`)
    await this.ensureTrustline(merchant, token)
    let hash = ''
    let left = before
    for (let i = 0; i < 20 && left > 0n; i++) {
      try {
        hash = await this.op(merchant, { kind: 'claim', token: token.contract })
        left = await this.client.getPendingBalance(pub, token.contract)
      } catch (e) {
        // Earlier rounds already paid out; the rest stays claimable.
        if (!hash) throw e
        break
      }
    }
    return { hash, amount: fromStroops(before > left ? before - left : 0n), unit, left: fromStroops(left) }
  }

  /**
   * Charge one of this wallet's own cards, the Noir app's POS "Receive": the
   * agent signs payment_escrow.pay, so the money lands here in one transaction.
   */
  async charge(wallet: Keypair, agentKp: Keypair, deviceHash: string, amount: number, unit: Unit): Promise<string> {
    this.requireTestnet()
    const own = await this.requireMine(deviceHash, wallet.publicKey())
    if (!own.active) throw new Error('This card was revoked and can’t pay.')
    const refused = await this.tapCheck(deviceHash, agentKp.publicKey(), amount, unit, { kind: 'pay', address: wallet.publicKey() })
    if (refused) throw new Error(refused)
    await this.ensureTrustline(wallet, tokenOf(unit))
    return this.op(agentKp, this.tapOp('pay', deviceHash, wallet.publicKey(), amount, tokenOf(unit)), 'The card’s agent')
  }

  /**
   * Who a tapped card pays when you *send* to it (frontend/src/lib/cardTap.ts):
   * someone else's card pays its owner; your own card pays its agent account.
   */
  async cardRecipient(deviceHash: string, wallet: string): Promise<{ address: string; mine: boolean }> {
    const own = await this.ownership(deviceHash, wallet)
    if (own.status === 'free') throw new Error('This card isn’t linked to a Noir account, so there’s no one to pay.')
    if (!own.active) throw new Error('This card was revoked.')
    if (own.status === 'mine') return { address: (await this.policy(deviceHash))?.agent ?? own.agent, mine: true }
    return { address: own.owner, mine: false }
  }

  /**
   * Unlink without stranding funds. Order matters: make sure the wallet can
   * receive the card's token → revoke_agent (sweep refuses while an agent is
   * live) → sweep_on_revoke in the escrow's own token → the agent account's
   * XLM above its reserve → device revoke, last, because the device record is
   * what a retry finds the agent by. Every step is decided by a read, so a
   * retry after a failure picks up where it stopped.
   */
  async unlink(wallet: Keypair, deviceHash: string, agentKp: Keypair | null) {
    this.requireTestnet()
    const pub = wallet.publicKey()
    const [own, policy, held, escrowToken] = await Promise.all([
      this.ownership(deviceHash, pub), this.policy(deviceHash), this.client.getEscrowBalance(deviceHash), this.client.getEscrowToken(deviceHash),
    ])
    if (own.status === 'other') throw new Error('This card is linked to another wallet.')
    // A previous owner's balance is theirs alone to take out; it doesn't block this unlink.
    const mine = held > 0n && (await this.escrowOwner(deviceHash)) === pub
    if (held > 0n && !mine && own.status !== 'mine') throw new Error('This card isn’t linked to your wallet, and its tap balance belongs to another one.')
    if (mine && !escrowToken) throw new Error('Couldn’t tell which token this card holds, so nothing was changed. Try again.')
    const token = tokenInfo(escrowToken ?? tokenOf(DEFAULT_UNIT).contract)
    if (mine) await this.ensureTrustline(wallet, token)

    const step = async <T>(doing: string, fn: () => Promise<T>): Promise<T> => {
      try { return await fn() } catch (e) {
        throw new Error(`Unlinking stopped while ${doing}. Nothing is lost: unlink again to finish. (${(e as Error).message})`)
      }
    }
    if (policy) await step('turning the card off', () => this.op(wallet, { kind: 'revokeAgent', deviceHash }))
    let escrowReturned = 0
    if (mine) {
      await step(`returning its ${token.label}`, async () => {
        // Read again: a tap may have been paid before the agent was revoked.
        const balance = await this.client.getEscrowBalance(deviceHash)
        try {
          if (balance > 0n) await this.op(wallet, { kind: 'sweepOnRevoke', deviceHash, token: token.contract })
        } catch (e) {
          // Skip only this step when the reply doesn't match the request. For a
          // token on Noir's list, stop here so the card stays linked.
          if (!(e instanceof RequestedCallError) || token.unit) throw e
          return
        }
        escrowReturned = fromStroops(balance)
      })
    }
    let agentSwept = 0
    if (agentKp) {
      await step('returning the agent’s XLM', async () => {
        const a = await this.account(agentKp.publicKey())
        const amount = Math.floor(spendable(a.xlm, a.subentries, 0.01) * 1e7) / 1e7
        if (!a.exists || amount <= 0) return
        await this.pay(agentKp, pub, amount)
        agentSwept = amount
      })
    }
    if (own.status === 'mine') await step('removing the card from the registry', () => this.op(wallet, { kind: 'revokeDevice', deviceHash }))
    return { escrowReturned, token: token.label, agentSwept }
  }

  /** Payment, or createAccount when the destination isn't on the network yet. */
  async pay(from: Keypair, destination: string, xlm: number, memo?: string): Promise<string> {
    if (isContractAccount(destination)) return this.payContract(from, destination, xlm, memo)
    if (!isAddress(destination)) throw new Error('That is not a Stellar address (G…).')
    if (destination === from.publicKey()) throw new Error('That is this wallet’s own address.')
    if (memo && !memoOk(memo)) throw new Error(`A memo is at most ${MEMO_MAX_BYTES} bytes.`)
    await this.requireSpendable(from.publicKey(), xlm)
    const dest = await this.account(destination)
    if (!dest.exists && xlm < MIN_CREATE_XLM) {
      throw new Error(`That account isn’t on the network yet. Send at least ${MIN_CREATE_XLM} XLM to open it.`)
    }
    return this.submitClassic(from, [dest.exists
      ? Operation.payment({ destination, asset: Asset.native(), amount: toAmount(xlm) })
      : Operation.createAccount({ destination, startingBalance: toAmount(xlm) })], memo)
  }

  /**
   * XLM to a contract account. A classic Payment can't reach one, so this
   * calls the XLM contract's transfer(from, to, amount). Our account is the
   * only authorizer (it is the source), so the recipient's __check_auth never
   * runs and one simulation covers the fee. Contract accounts take no memo.
   */
  async payContract(from: Keypair, destination: string, xlm: number, memo?: string): Promise<string> {
    if (this.network !== 'TESTNET') throw new Error('Paying a smart wallet (C…) works on Testnet for now.')
    if (memo) throw new Error('Smart wallets (addresses starting with C) don’t use memos. Remove the memo to send.')
    const prepared = await this.prepareTransfer(from.publicKey(), destination, xlm)
    const lacking = await this.feeShortfall(from.publicKey(), Number(prepared.fee) / 1e7, 'Your wallet', xlm)
    if (lacking) throw new Error(lacking)
    prepared.sign(from)
    try {
      return await this.client.submit(prepared.toXDR())
    } catch (e) {
      if (/rejected by the network|failed on-chain/.test(String((e as Error)?.message))) throw e
      throw unconfirmed(prepared.hash().toString('hex'))
    }
  }

  /** The network fee, in XLM, for paying `xlm` to a contract account; null when it can't be quoted. */
  async contractFeeXlm(source: string, destination: string, xlm: number): Promise<number | null> {
    if (this.network !== 'TESTNET') return null
    try { return Number((await this.prepareTransfer(source, destination, xlm)).fee) / 1e7 } catch { return null }
  }

  private async prepareTransfer(source: string, destination: string, xlm: number) {
    const account = await this.client.server.getAccount(source)
    const stroops = BigInt(Math.round(xlm * 1e7))
    const contractId = Asset.native().contractId(this.passphrase)
    const args = [Address.fromString(source).toScVal(), Address.fromString(destination).toScVal(), nativeToScVal(stroops, { type: 'i128' })]
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.passphrase })
      .addOperation(new Contract(contractId).call('transfer', ...args))
      .setTimeout(300).build()
    const prepared = await this.client.server.prepareTransaction(tx)
    assertRequestedCall(prepared, { contractId, method: 'transfer', args }, source)
    return prepared
  }

  private async submitClassic(from: Keypair, ops: xdr.Operation[], memo?: string): Promise<string> {
    const source = await this.horizon.loadAccount(from.publicKey())
    const builder = new TransactionBuilder(source, { fee: String(await this.horizon.fetchBaseFee()), networkPassphrase: this.passphrase }).setTimeout(180)
    for (const op of ops) builder.addOperation(op)
    if (memo) builder.addMemo(Memo.text(memo))
    const tx = builder.build()
    tx.sign(from)
    try {
      return (await this.horizon.submitTransaction(tx)).hash
    } catch (e) {
      const res = (e as { response?: { status?: number; data?: { extras?: { result_codes?: { transaction?: string; operations?: string[] } } } } })?.response
      const codes = res?.data?.extras?.result_codes
      if (codes) throw new Error(`The network refused the transaction (${[codes.transaction, ...(codes.operations ?? [])].filter(Boolean).join(', ')}).`)
      if (res?.status && res.status < 500) throw e
      throw unconfirmed(tx.hash().toString('hex'))
    }
  }
}

// ── Payment requests (frontend/src/lib/paymentQr.ts) ────────────────

export interface PaymentRequest {
  destination: string; amount?: string; memo?: string
  /** Set when the link asks for Testnet USDC; without it the amount is XLM. */
  unit?: 'USDC'
}

const SEP7 = 'web+stellar:pay?'

/** SEP-0007 pay URI, the format the app's Receive QR uses, so any Stellar wallet can scan it. */
export function paymentUri(req: PaymentRequest): string {
  const parts: [string, string][] = [['destination', req.destination]]
  if (req.amount && Number(req.amount) > 0) parts.push(['amount', toAmount(Number(req.amount))])
  if (req.memo?.trim()) parts.push(['memo', req.memo.trim()], ['memo_type', 'MEMO_TEXT'])
  return SEP7 + parts.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
}

/** A pasted address, SEP-7 pay URI or the app's older `G…?asset=XLM`; null when it isn't payable. */
export function parsePaymentRequest(raw: string): PaymentRequest | null {
  const text = raw.trim()
  if (text.toLowerCase().startsWith(SEP7)) {
    let q: URLSearchParams
    try { q = new URLSearchParams(text.slice(SEP7.length)) } catch { return null }
    const destination = q.get('destination')?.trim() ?? ''
    if (!isAddress(destination)) return null
    const asset = q.get('asset_code')?.toUpperCase()
    const usdc = asset === 'USDC' && q.get('asset_issuer') === USDC_ISSUER
    if (asset && asset !== 'XLM' && !usdc) return null
    const out: PaymentRequest = usdc ? { destination, unit: 'USDC' } : { destination }
    const amount = q.get('amount')
    if (amount && /^\d+(\.\d{1,7})?$/.test(amount) && Number(amount) > 0) out.amount = amount
    const memo = q.get('memo')
    if (memo) {
      // A memo we can't carry would land a deposit without its reference
      // (exchanges credit by memo), so refuse the link instead of dropping it.
      if ((q.get('memo_type') ?? 'MEMO_TEXT').toUpperCase() !== 'MEMO_TEXT' || !memoOk(memo)) return null
      out.memo = memo
    }
    return out
  }
  const destination = text.split('?')[0]
  return isAddress(destination) ? { destination } : null
}

// ── Activity (Horizon /accounts/:id/payments?join=transactions) ─────

export interface HorizonOp {
  id: string
  type: string
  created_at: string
  transaction_hash: string
  transaction_successful?: boolean
  from?: string; to?: string; amount?: string; asset_type?: string; asset_code?: string
  funder?: string; account?: string; starting_balance?: string
  source_account?: string
  function?: string
  asset_balance_changes?: { from?: string; to?: string; amount: string; asset_type: string; asset_code?: string }[]
  transaction?: { memo?: string; memo_type?: string; fee_charged?: string | number; successful?: boolean }
}

export interface ActivityItem {
  id: string
  hash: string
  at: string
  direction: 'in' | 'out' | 'self'
  /** What happened, in a few words. */
  title: string
  amount: number | null
  asset: string
  counterparty: string | null
  memo: string | null
  feeXlm: number | null
  ok: boolean
}

/** One Horizon payments-stream record, from the point of view of `me`. */
export function toActivity(op: HorizonOp, me: string): ActivityItem {
  const tx = op.transaction
  const base = {
    id: op.id, hash: op.transaction_hash, at: op.created_at,
    memo: tx?.memo_type === 'text' && tx.memo ? tx.memo : null,
    feeXlm: tx?.fee_charged != null ? Number(tx.fee_charged) / 1e7 : null,
    ok: tx?.successful ?? op.transaction_successful ?? true,
  }
  const asset = (t?: string, c?: string) => (t === 'native' || !t ? 'XLM' : c ?? t)
  switch (op.type) {
    case 'create_account': {
      const out = op.funder === me
      return { ...base, direction: out ? 'out' : 'in', title: out ? 'Opened an account' : 'Account opened', amount: Number(op.starting_balance), asset: 'XLM', counterparty: (out ? op.account : op.funder) ?? null }
    }
    case 'payment':
    case 'path_payment_strict_send':
    case 'path_payment_strict_receive': {
      const dir = op.from === me && op.to === me ? 'self' : op.from === me ? 'out' : 'in'
      return { ...base, direction: dir, title: dir === 'out' ? 'Sent' : dir === 'in' ? 'Received' : 'Moved', amount: Number(op.amount), asset: asset(op.asset_type, op.asset_code), counterparty: (dir === 'out' ? op.to : op.from) ?? null }
    }
    case 'invoke_host_function': {
      // Token movements the contract made: escrow deposits, withdrawals, sweeps.
      const changes = op.asset_balance_changes ?? []
      const mine = changes.find((c) => c.from === me || c.to === me)
      const out = mine?.from === me
      return {
        ...base, direction: mine ? (out ? 'out' : 'in') : 'self',
        title: mine ? (out ? 'Contract deposit' : 'Contract payout') : 'Contract call',
        amount: mine ? Number(mine.amount) : null, asset: asset(mine?.asset_type, mine?.asset_code),
        counterparty: (mine ? (out ? mine.to : mine.from) : null) ?? null,
      }
    }
    default:
      return { ...base, direction: 'self', title: op.type.replace(/_/g, ' '), amount: op.amount ? Number(op.amount) : null, asset: asset(op.asset_type, op.asset_code), counterparty: null }
  }
}

// ── Payment requests that watch for the payment (components/flow/PaymentRequestQr.tsx) ──

export interface PaymentRecord {
  id: string; type: string; transaction_hash: string
  to?: string; from?: string; amount?: string; asset_type?: string
  account?: string; funder?: string; starting_balance?: string
}

/** The first XLM payment to `me` among `records` that covers `want` (0 = any amount). */
export function matchIncoming(records: PaymentRecord[], me: string, want: number): { hash: string; from: string; amount: number } | null {
  for (const r of records) {
    const hit = r.type === 'payment' && r.to === me && r.from !== me && r.asset_type === 'native'
      ? { amount: Number(r.amount), from: r.from! }
      : r.type === 'create_account' && r.account === me ? { amount: Number(r.starting_balance), from: r.funder! } : null
    // Small tolerance for float formatting; a short payment doesn't settle the request.
    if (hit && (!want || hit.amount + 1e-7 >= want)) return { hash: r.transaction_hash, ...hit }
  }
  return null
}
