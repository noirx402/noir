import {
  Keypair,
  TransactionBuilder,
  Account,
  Contract,
  Operation,
  Asset,
  Memo,
  BASE_FEE,
  Networks,
  rpc,
  xdr,
  Address,
  Horizon,
  authorizeEntry,
  StrKey,
  nativeToScVal,
} from '@stellar/stellar-sdk/axios'
import { Buffer } from 'buffer'
import { TransactionBase } from '@stellar/stellar-sdk/axios'
import type { Transaction, AssetCode, TokenBalance } from '@/types'
import { logger } from '@/lib/logger'
import type { SwapAsset } from '@/domain/swap'
import { CLOCK_MESSAGE } from '@/lib/stellarErrors'
import { decimalToStroops } from '@/lib/stellarAccount'
import { assertRequestedCall } from '@/lib/requestedCall'

declare const __DEV__: boolean | undefined

const IS_DEV = typeof __DEV__ !== 'undefined' ? __DEV__ : false

TransactionBase.prototype.toXDR = function () {
  const raw = this.toEnvelope().toXDR()
  return Buffer.from(raw).toString('base64')
}

// Horizon's submitTransaction does NOT call TransactionBase.toXDR — it calls
// `transaction.toEnvelope().toXDR().toString('base64')` directly on the
// envelope.  In React Native, js-xdr's envelope toXDR returns a native
// Uint8Array whose `.toString('base64')` is ignored (comma-separated bytes),
// so Horizon rejects the payload.  Patch the envelope class the same way.
const origEnvelopeToXDR = xdr.TransactionEnvelope.prototype.toXDR
type EnvelopeToXDR = (format?: 'raw' | 'base64' | 'hex') => any
const patchEnvelopeToXDR = (proto: any, orig: EnvelopeToXDR) => {
  proto.toXDR = function (format?: 'raw' | 'base64' | 'hex') {
    const raw = orig.call(this)
    if (format && format !== 'raw') return Buffer.from(raw).toString(format)
    return Buffer.from(raw)
  }
}
patchEnvelopeToXDR(xdr.TransactionEnvelope.prototype, origEnvelopeToXDR as EnvelopeToXDR)
if (xdr.FeeBumpTransactionEnvelope.prototype.toXDR !== xdr.TransactionEnvelope.prototype.toXDR) {
  const origFeeBumpToXDR = xdr.FeeBumpTransactionEnvelope.prototype.toXDR
  patchEnvelopeToXDR(xdr.FeeBumpTransactionEnvelope.prototype, origFeeBumpToXDR as EnvelopeToXDR)
}

const CACHE_TTL_MS = 30000
// Short TTL for balances: long enough to collapse the back-to-back
// syncAgentsFromDevices() -> listAgents() double-fetch and rapid re-renders,
// short enough that pull-to-refresh still reflects a real top-up quickly.
const BALANCE_CACHE_TTL_MS = 10000

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

type Cache<T> = ((key: string, ttl: number, fetcher: () => Promise<T>) => Promise<T>) & {
  invalidate(key: string): void
}

/** TTL cache. A rejected fetcher is NOT cached, so a transient failure can't stick. */
function makeCache<T>(): Cache<T> {
  const store = new Map<string, CacheEntry<T>>()
  const get = async (key: string, ttl: number, fetcher: () => Promise<T>): Promise<T> => {
    const existing = store.get(key)
    if (existing && Date.now() < existing.expiresAt) {
      return existing.value
    }
    const value = await fetcher()
    store.set(key, { value, expiresAt: Date.now() + ttl })
    return value
  }
  return Object.assign(get, { invalidate: (key: string) => { store.delete(key) } })
}

const DEFAULT_TIMEOUT_MS = 20000

/**
 * How long a transaction stays valid. Short on purpose: txMonitor calls a
 * payment "never sent" once Stellar still doesn't know it after
 * GIVE_UP_AFTER_MS, which is only true while this is far below that.
 */
const TX_VALID_SECONDS = 30

/**
 * Horizon's error title is just "Transaction Failed"; the reason lives in
 * extras.result_codes (op_underfunded, tx_bad_seq, …). Keep the codes so
 * humanizeStellarError() can turn them into a sentence.
 */
function toSdkAsset(a: SwapAsset): Asset {
  return a === 'native' ? Asset.native() : new Asset(a.code, a.issuer)
}

/** Swap failures in plain words; the rest fall through to horizonErrorText. */
function swapErrorText(err: any): string {
  const ops: string[] = err?.response?.data?.extras?.result_codes?.operations ?? []
  if (ops.includes('op_under_dest_min')) return 'The price moved past your slippage limit. Get a new quote and try again.'
  if (ops.includes('op_too_few_offers')) return 'There isn’t enough liquidity for this swap right now. Try a smaller amount.'
  if (ops.includes('op_underfunded')) return 'Not enough balance for this swap and its fee.'
  if (ops.includes('op_low_reserve')) return 'Adding this token needs 0.5 XLM more reserve. Add XLM first.'
  return horizonErrorText(err)
}

/** Network result codes people actually hit, in plain words. */
const OP_ERRORS: Record<string, string> = {
  op_no_trust: 'The recipient hasn’t added this token yet. Ask them to add it first.',
  op_not_authorized: 'The token’s issuer hasn’t approved the recipient to hold it.',
  op_line_full: 'The recipient can’t hold more of this token (their limit is reached).',
  op_underfunded: 'Not enough balance for this amount and the network fee.',
  op_low_reserve: 'This would take the account below its XLM minimum balance.',
  op_no_destination: 'The recipient account doesn’t exist yet. Send at least 1 XLM to open it.',
  op_src_no_trust: 'You don’t hold this token.',
  tx_insufficient_balance: 'Not enough XLM for the network fee.',
  tx_bad_seq: 'Another transaction from this wallet went first. Try again.',
  tx_too_late: CLOCK_MESSAGE,
  tx_too_early: CLOCK_MESSAGE,
}

function horizonErrorText(err: any): string {
  const data = err?.response?.data
  const codes = data?.extras?.result_codes
  const list = [codes?.transaction, ...(Array.isArray(codes?.operations) ? codes.operations : [])].filter(Boolean)
  const plain = list.map((c: string) => OP_ERRORS[c]).find(Boolean)
  if (plain) return plain
  const base = data?.detail || data?.title || err?.message || 'Transaction failed'
  return list.length ? `${base} (${list.join(', ')})` : base
}

/**
 * True when a submit ended without an answer from Stellar (our timeout, a
 * dropped connection, Horizon's 504): the transaction may still be applied,
 * so it must not be reported as failed.
 */
function noAnswer(err: any): boolean {
  const status = err?.response?.status
  return status === undefined || status === 504
}

/** An error for a submitted transaction whose outcome isn't known: callers keep it pending, not failed. */
/** Horizon's invoke_host_function record called a contract's `transfer` (a token payment). */
function isTransferCall(r: any): boolean {
  try {
    const fn = r?.parameters?.[1]
    if (!fn?.value) return false
    const v = xdr.ScVal.fromXDR(fn.value, 'base64')
    return v.switch().name === 'scvSymbol' && v.sym().toString() === 'transfer'
  } catch {
    return false
  }
}

/** The Stellar Asset Contract that moves XLM or a classic token to a contract account. */
function contractTransferToken(code: string | undefined, issuer: string | undefined, passphrase: string): string {
  return code && code !== 'XLM' && issuer ? new Asset(code, issuer).contractId(passphrase) : Asset.native().contractId(passphrase)
}

function unconfirmed(message: string, unconfirmedHash: string): Error {
  return Object.assign(new Error(message), { unconfirmedHash })
}

/**
 * Fail fast instead of hanging forever. Horizon and Soroban RPC calls on the
 * public testnet regularly stall without an HTTP error, and the SDK configures
 * no request timeout — a stuck request would otherwise block the UI
 * indefinitely. The underlying promise is NOT cancelled; it settles later and
 * is ignored.
 */
function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s — Stellar is slow or unreachable, check your connection and retry`))
    }, timeoutMs)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

export interface StellarServiceOptions {
  network?: 'testnet' | 'mainnet'
  sorobanRpcUrl?: string
  networkPassphrase?: string
}

export interface BalanceResult {
  xlm: number
  /** Non-XLM tokens held through trustlines. */
  tokens: TokenBalance[]
  /**
   * Trustlines, offers, signers and data entries. Each one locks another base
   * reserve, so spendable balance cannot be computed without it.
   */
  subentryCount: number
}

export interface InvokeParams {
  contractId: string
  method: string
  args: xdr.ScVal[]
  signerSecret: string
  /** Pre-loaded Horizon account — skips the Horizon loadAccount call. */
  sourceAccount?: any
  /** Told the transaction hash right before it is sent. */
  beforeSend?: (hash: string) => void
}

export interface ReadParams {
  contractId: string
  method: string
  args: xdr.ScVal[]
  source: string
}

export interface RegisterDeviceParams {
  contractId: string
  deviceHashHex: string
  walletSecret: string
}

/** XLM, subentries and every trustline from a Horizon account record. */
export function balanceOf(account: any): BalanceResult {
  const balances = (account.balances ?? []) as any[]
  const native = balances.find((b) => b.asset_type === 'native')
  return {
    xlm: parseFloat(native?.balance ?? '0'),
    subentryCount: account.subentry_count ?? 0,
    tokens: balances
      .filter((b) => b.asset_type === 'credit_alphanum4' || b.asset_type === 'credit_alphanum12')
      .map((b) => ({
        code: b.asset_code, issuer: b.asset_issuer, balance: b.balance, limit: b.limit,
        buyingLiabilities: b.buying_liabilities, sellingLiabilities: b.selling_liabilities,
        authorized: b.is_authorized !== false,
      })),
  }
}

/** The memo for a payment, or undefined for none. Throws on a value Stellar would refuse. */
export function buildMemo(value: string | undefined, type?: 'id' | 'hash' | 'return'): Memo | undefined {
  const v = value?.trim()
  if (!v) return undefined
  if (!type) return Memo.text(v)
  if (type === 'id') {
    if (!/^\d{1,20}$/.test(v) || BigInt(v) > 18446744073709551615n) throw new Error('That memo ID isn’t a valid number.')
    return Memo.id(v)
  }
  if (!/^[0-9a-fA-F]{64}$/.test(v)) throw new Error('That memo isn’t a valid 32-byte hash.')
  return type === 'hash' ? Memo.hash(v) : Memo.return(v)
}

/**
 * What a strict-send swap actually delivered, read from the transaction
 * result (7-decimal string), or undefined when it can't be read.
 */
export function swapReceived(resultXdr: string | undefined): string | undefined {
  if (!resultXdr) return undefined
  try {
    const ops = xdr.TransactionResult.fromXDR(resultXdr, 'base64').result().results() ?? []
    for (const op of ops) {
      const tr = op.tr()
      if (tr.switch().name !== 'pathPaymentStrictSend') continue
      const stroops = BigInt(tr.pathPaymentStrictSendResult().success().last().amount().toString())
      const whole = stroops / 10_000_000n
      const frac = (stroops % 10_000_000n).toString().padStart(7, '0')
      return `${whole}.${frac}`
    }
  } catch { /* fall back to the quoted minimum */ }
  return undefined
}

export class StellarService {
  private horizon: Horizon.Server
  private soroban: rpc.Server
  private networkPassphrase: string
  private network: 'testnet' | 'mainnet'
  private existsCache: Cache<boolean>
  private balanceCache: Cache<BalanceResult>

  constructor(opts?: StellarServiceOptions) {
    const isTestnet = opts?.network !== 'mainnet'
    this.network = isTestnet ? 'testnet' : 'mainnet'
    this.horizon = new Horizon.Server(
      isTestnet ? 'https://horizon-testnet.stellar.org' : 'https://horizon.stellar.org',
    )
    this.soroban = new rpc.Server(
      opts?.sorobanRpcUrl ?? (isTestnet ? 'https://soroban-testnet.stellar.org' : 'https://soroban.stellar.org'),
    ) as rpc.Server
    this.networkPassphrase = opts?.networkPassphrase ?? (isTestnet ? Networks.TESTNET : Networks.PUBLIC)
    this.existsCache = makeCache<boolean>()
    this.balanceCache = makeCache<BalanceResult>()
  }

  get networkName() { return this.network }
  get passphrase() { return this.networkPassphrase }

  setNetwork(network: 'testnet' | 'mainnet'): void {
    if (network === this.network) return
    const isTestnet = network !== 'mainnet'
    this.network = isTestnet ? 'testnet' : 'mainnet'
    this.horizon = new Horizon.Server(
      isTestnet ? 'https://horizon-testnet.stellar.org' : 'https://horizon.stellar.org',
    )
    this.soroban = new rpc.Server(
      isTestnet ? 'https://soroban-testnet.stellar.org' : 'https://soroban.stellar.org',
    ) as rpc.Server
    this.networkPassphrase = isTestnet ? Networks.TESTNET : Networks.PUBLIC
    // Caches are keyed by address only; the same address has a different
    // balance on each network, so drop them or the old network's numbers stick.
    this.existsCache = makeCache<boolean>()
    this.balanceCache = makeCache<BalanceResult>()
    logger.debug(`[StellarService] network switched to ${this.network}`)
  }

  private get friendbotUrl(): string | null {
    return this.network === 'testnet' ? 'https://friendbot-testnet.stellar.org' : null
  }

  /**
   * Contract events from Soroban RPC, oldest first. Pass `cursor` to resume
   * after the last page, or `startLedger` for the first read. RPC keeps
   * about a day of events.
   */
  async getContractEvents(params: {
    contractIds: string[]; cursor?: string; startLedger?: number; limit?: number
  }): Promise<{ events: rpc.Api.EventResponse[]; cursor: string; latestLedger: number }> {
    const filters = [{ type: 'contract' as const, contractIds: params.contractIds }]
    const limit = params.limit ?? 100
    const res = params.cursor
      ? await this.soroban.getEvents({ filters, cursor: params.cursor, limit })
      : await this.soroban.getEvents({ filters, startLedger: params.startLedger ?? 1, limit })
    return { events: res.events, cursor: res.cursor, latestLedger: res.latestLedger }
  }

  /**
   * Latest ledger number via getHealth. (getLatestLedger decodes the whole
   * ledger header and breaks on newer XDR; see frontend/AGENTS.md.)
   */
  async latestLedgerNumber(): Promise<number> {
    return (await this.soroban.getHealth()).latestLedger
  }

  /**
   * Time bounds for a new transaction, from Stellar's clock instead of the
   * phone's: with a phone clock that is behind, a 30-second limit is already
   * over when it is set. The SDK notes the Date header of every Horizon
   * answer (the account load just before this one counts) and asks once if it
   * has none from the last five minutes. Falls back to the phone's clock.
   */
  private async timebounds(): Promise<{ minTime: number; maxTime: number }> {
    try {
      const t = await withTimeout(this.horizon.fetchTimebounds(TX_VALID_SECONDS), '[timebounds]', 8000)
      return { minTime: 0, maxTime: Number(t.maxTime) }
    } catch {
      return { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + TX_VALID_SECONDS }
    }
  }

  // ── Account Management (Horizon) ──────────────────────────────

  createKeypair(): { publicKey: string; secretKey: string } {
    const kp = Keypair.random()
    return { publicKey: kp.publicKey(), secretKey: kp.secret() }
  }

  async accountExists(publicKey: string, retries = 2): Promise<boolean> {
    const exists = await this.existsCache(publicKey, CACHE_TTL_MS, async () => {
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          await withTimeout(this.horizon.loadAccount(publicKey), '[accountExists]', 12000)
          return true
        } catch (e: any) {
          const status = e?.response?.status ?? e?.response?.statusCode
          const isNotFound = status === 404 || e?.name === 'NotFoundError'
          const timedOut = typeof e?.message === 'string' && e.message.includes('timed out')
          if (!isNotFound && !timedOut && attempt < retries) {
            await new Promise(r => setTimeout(r, 1500))
            continue
          }
          if (isNotFound) return false
          if (timedOut) return false
        }
      }
      return false
    })
    // Only "exists" is cached. A missing account appears the moment Friendbot
    // or a payment funds it — caching "no" made a freshly funded wallet look
    // absent for 30s, so registration right after onboarding failed.
    if (!exists) this.existsCache.invalidate(publicKey)
    return exists
  }

  /**
   * XLM + token balances. Only a missing (never-funded) account reads as 0;
   * any other failure throws, so callers can keep the last known balance or
   * say "couldn't check" instead of showing a false empty wallet.
   */
  async getBalanceStrict(publicKey: string): Promise<BalanceResult> {
    try {
      return await this.balanceCache(publicKey, BALANCE_CACHE_TTL_MS, async () => {
        const account = await withTimeout(this.horizon.loadAccount(publicKey), '[getBalance]', 12000)
        return balanceOf(account)
      })
    } catch (e: any) {
      const status = e?.response?.status ?? e?.response?.statusCode
      if (status === 404 || e?.name === 'NotFoundError') return { xlm: 0, subentryCount: 0, tokens: [] }
      throw e
    }
  }

  /** Drop the cached balance for an account after it sends or receives funds. */
  invalidateBalance(publicKey: string): void {
    this.balanceCache.invalidate(publicKey)
  }

  /**
   * Recent payment history for `publicKey` straight from Horizon. Covers
   * classic payments, account creation, path payments, and Soroban transfers
   * (invoke_host_function with asset balance changes). Returns [] for an
   * unfunded account.
   */
  async getPaymentHistory(publicKey: string, limit = 50): Promise<Transaction[]> {
    try {
      const page = await withTimeout(
        this.horizon.payments().forAccount(publicKey).order('desc').limit(limit).join('transactions').call(),
        '[getPaymentHistory]',
        15000,
      )
      const out: Transaction[] = []
      for (const r of page.records as any[]) {
        let amount = 0
        let assetCode = 'XLM'
        let direction: 'in' | 'out' = 'out'
        let counterparty = ''
        let label = ''
        let swapFrom: Transaction['swapFrom']

        switch (r.type) {
          case 'create_account':
            amount = parseFloat(r.starting_balance)
            direction = r.account === publicKey ? 'in' : 'out'
            counterparty = direction === 'in' ? r.funder : r.account
            label = direction === 'in' ? 'Account funded' : 'Account created'
            break
          case 'payment':
            amount = parseFloat(r.amount)
            assetCode = r.asset_type === 'native' ? 'XLM' : r.asset_code
            direction = r.to === publicKey ? 'in' : 'out'
            counterparty = direction === 'in' ? r.from : r.to
            label = direction === 'in' ? 'Received' : 'Sent'
            break
          case 'path_payment_strict_send':
          case 'path_payment_strict_receive': {
            // `amount`/`asset_*` are what arrived; `source_*` is what left.
            const sourceCode = r.source_asset_type === 'native' ? 'XLM' : r.source_asset_code
            const destCode = r.asset_type === 'native' ? 'XLM' : r.asset_code
            if (r.from === publicKey && r.to === publicKey) {
              // A swap: both sides are ours, so show what was spent and what came back.
              amount = parseFloat(r.amount)
              assetCode = destCode
              direction = 'in'
              swapFrom = { amountCents: parseFloat(r.source_amount) * 100, assetCode: sourceCode }
              label = `${sourceCode} → ${destCode}`
              break
            }
            direction = r.to === publicKey ? 'in' : 'out'
            // Outgoing: what left this account, not what the recipient got.
            amount = parseFloat(direction === 'in' ? r.amount : (r.source_amount ?? r.amount))
            assetCode = direction === 'in' ? destCode : (r.source_amount ? sourceCode : destCode)
            counterparty = direction === 'in' ? r.from : r.to
            label = direction === 'in' ? 'Received' : 'Sent'
            break
          }
          case 'invoke_host_function': {
            const change = (r.asset_balance_changes ?? []).find(
              (c: any) => c.from === publicKey || c.to === publicKey,
            )
            if (!change) continue // contract call with no value moved for us
            amount = parseFloat(change.amount)
            assetCode = change.asset_type === 'native' ? 'XLM' : change.asset_code
            direction = change.to === publicKey ? 'in' : 'out'
            counterparty = direction === 'in' ? change.from : change.to
            // A token contract's transfer is a plain payment (Send to a smart
            // wallet, C...); any other call (card funding, claims) is a contract payment.
            label = direction === 'in'
              ? (isTransferCall(r) ? 'Received' : 'Contract payout')
              : (isTransferCall(r) ? 'Sent' : 'Contract payment')
            break
          }
          default:
            continue
        }

        const short = counterparty ? `${counterparty.slice(0, 4)}…${counterparty.slice(-4)}` : ''
        out.push({
          id: String(r.id),
          stellarTxHash: r.transaction_hash ?? null,
          merchantId: counterparty,
          merchantName: short ? `${label} · ${short}` : label,
          userId: publicKey,
          deviceId: '',
          // Not rounded to cents: a 0.0015 XLM payment must not read as 0.00.
          amountCents: amount * 100,
          assetCode: assetCode as AssetCode,
          status: r.transaction_successful === false ? 'failed' : 'confirmed',
          errorMessage: null,
          createdAt: r.created_at,
          direction,
          ...(swapFrom ? { swapFrom } : {}),
        })
      }
      return out
    } catch (e: any) {
      const status = e?.response?.status ?? e?.response?.statusCode
      if (status === 404 || e?.name === 'NotFoundError') return []
      throw e
    }
  }

  /** Submit a signed payment; without an answer, returns the hash so it can be tracked. */
  private async submitClassic(tx: ReturnType<TransactionBuilder['build']>, label: string, beforeSend?: (hash: string) => void): Promise<{ hash: string } | { error: string; unconfirmedHash?: string }> {
    const hash = Buffer.from(tx.hash()).toString('hex')
    beforeSend?.(hash)
    try {
      const result = await withTimeout(this.horizon.submitTransaction(tx), label, 20000)
      return { hash: result.hash }
    } catch (err: any) {
      return { error: horizonErrorText(err), ...(noAnswer(err) ? { unconfirmedHash: hash } : {}) }
    }
  }

  async submitPayment(params: {
    sourceSecret: string
    destination: string
    amount: string
    assetCode?: string
    assetIssuer?: string
    /** Optional memo. Text is capped at 28 bytes by Stellar; longer text is rejected. */
    memo?: string
    /**
     * Absent = MEMO_TEXT. 'id' takes a decimal uint64 string; 'hash' and
     * 'return' take 64 hex characters (exchanges credit deposits by these).
     */
    memoType?: 'id' | 'hash' | 'return'
    /** Told the transaction hash right before it is sent. */
    beforeSend?: (hash: string) => void
  }): Promise<{ hash: string } | { error: string; unconfirmedHash?: string }> {
    try {
      // Build the memo first: a bad one must stop the payment, never be dropped.
      const memo = buildMemo(params.memo, params.memoType)
      const sourceKp = Keypair.fromSecret(params.sourceSecret)
      const sourcePub = sourceKp.publicKey()

      // Verify source exists on Horizon
      let sourceAccount
      try {
        sourceAccount = await withTimeout(this.horizon.loadAccount(sourcePub), '[submitPayment]', 12000)
      } catch (e: any) {
        if (typeof e?.message === 'string' && e.message.includes('timed out')) {
          return { error: e.message }
        }
        return { error: 'Source account not found — fund it first' }
      }

      // A contract account (C...: smart, passkey and post-quantum wallets)
      // can't receive a classic Payment. Pay it through the asset's Stellar
      // Asset Contract instead: transfer(from, to, amount). Only our own
      // account authorizes it (it is the source), so the recipient's
      // __check_auth never runs and no second simulation is needed.
      if (StrKey.isValidContract(params.destination)) {
        if (memo) return { error: 'Smart wallets (addresses starting with C) don’t use memos. Remove the memo to send.' }
        try {
          const hash = await this.invokeContractAndWait({
            contractId: contractTransferToken(params.assetCode, params.assetIssuer, this.networkPassphrase),
            method: 'transfer',
            args: [
              Address.fromString(sourcePub).toScVal(),
              Address.fromString(params.destination).toScVal(),
              nativeToScVal(decimalToStroops(params.amount), { type: 'i128' }),
            ],
            signerSecret: params.sourceSecret,
            sourceAccount,
            beforeSend: params.beforeSend,
          })
          return { hash }
        } catch (e: any) {
          return e?.unconfirmedHash ? { error: e.message, unconfirmedHash: e.unconfirmedHash } : { error: e?.message ?? 'Transaction failed' }
        }
      }

      // Verify destination exists (Stellar Payment requires it)
      const destExists = await this.accountExists(params.destination)
      if (!destExists) {
        return { error: `Destination account ${params.destination.slice(0, 8)}... does not exist — send at least 1 XLM via create account first` }
      }

      const asset =
        params.assetCode && params.assetCode !== 'XLM' && params.assetIssuer
          ? new Asset(params.assetCode, params.assetIssuer)
          : Asset.native()

      const builder = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
        timebounds: await this.timebounds(),
      }).addOperation(
        Operation.payment({
          destination: params.destination,
          asset,
          amount: params.amount,
        }),
      )

      if (memo) builder.addMemo(memo)

      const tx = builder.build()

      tx.sign(sourceKp)
      const result = await this.submitClassic(tx, '[submitPayment]', params.beforeSend)
      return result
    } catch (err: any) {
      return { error: horizonErrorText(err) }
    }
  }

  /**
   * Network fee, in XLM, for paying a contract account (C...): a Soroban
   * transfer costs the base fee plus a resource fee, unlike a classic
   * payment's flat 0.00001 XLM. Null when the quote fails (the send screen
   * then says the fee is shown on confirmation).
   */
  async contractTransferFeeXlm(params: { source: string; destination: string; amount: string; assetCode?: string; assetIssuer?: string }): Promise<number | null> {
    try {
      const account = await withTimeout(this.horizon.loadAccount(params.source), '[contractTransferFee]', 12000)
      const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.networkPassphrase, timebounds: await this.timebounds() })
        .addOperation(new Contract(contractTransferToken(params.assetCode, params.assetIssuer, this.networkPassphrase)).call('transfer',
          Address.fromString(params.source).toScVal(),
          Address.fromString(params.destination).toScVal(),
          nativeToScVal(decimalToStroops(params.amount), { type: 'i128' })))
        .build()
      const sim: any = await withTimeout(this.soroban.simulateTransaction(tx), '[contractTransferFee]', 20000)
      if (rpc.Api.isSimulationError(sim)) return null
      return (Number(BASE_FEE) + Number(sim.minResourceFee)) / 1e7
    } catch {
      return null
    }
  }

  /** Submit a transaction already signed on this phone (classic, via Horizon). Throws a plain-language error. */
  async submitSignedXdr(xdrB64: string): Promise<string> {
    try {
      const tx = TransactionBuilder.fromXDR(xdrB64, this.networkPassphrase)
      const result = await withTimeout(this.horizon.submitTransaction(tx as any), '[submitSignedXdr]', 20000)
      return result.hash
    } catch (err: any) {
      throw new Error(horizonErrorText(err))
    }
  }

  /**
   * Best Stellar DEX route for swapping exactly `amount` of `from` into `to`
   * (Horizon's strict-send path finder: order books and liquidity pools).
   * Null when there is no route.
   */
  /** How much `from` it takes to deliver exactly `amount` of `to` (cheapest path), or null. */
  async receiveQuote(params: { from: SwapAsset; to: SwapAsset; amount: string }): Promise<{ send: string } | null> {
    const res: any = await withTimeout(
      this.horizon.strictReceivePaths([toSdkAsset(params.from)], toSdkAsset(params.to), params.amount).call(),
      '[receiveQuote]', 12000,
    )
    const records: any[] = res?.records ?? []
    if (!records.length) return null
    const best = records.reduce((a, b) => (Number(b.source_amount) < Number(a.source_amount) ? b : a))
    return { send: best.source_amount }
  }

  async swapQuote(params: { from: SwapAsset; to: SwapAsset; amount: string }): Promise<{ receive: string; path: SwapAsset[] } | null> {
    const res: any = await withTimeout(
      this.horizon.strictSendPaths(toSdkAsset(params.from), params.amount, [toSdkAsset(params.to)]).call(),
      '[swapQuote]', 12000,
    )
    const records: any[] = res?.records ?? []
    if (!records.length) return null
    const best = records.reduce((a, b) => (Number(b.destination_amount) > Number(a.destination_amount) ? b : a))
    return {
      receive: best.destination_amount,
      path: (best.path ?? []).map((p: any) => (p.asset_type === 'native' ? 'native' : { code: p.asset_code, issuer: p.asset_issuer })),
    }
  }

  /**
   * Swap exactly `sendAmount` of `from` into at least `minReceive` of `to`,
   * paid to the wallet itself. If the wallet doesn't hold `to` yet, the same
   * transaction adds its trustline (0.5 XLM reserve). Signed on this device;
   * all or nothing.
   */
  async submitSwap(params: {
    sourceSecret: string; from: SwapAsset; to: SwapAsset; sendAmount: string; minReceive: string; path: SwapAsset[]
  }): Promise<{ hash: string; received?: string } | { error: string; unconfirmedHash?: string }> {
    try {
      const kp = Keypair.fromSecret(params.sourceSecret)
      const account: any = await withTimeout(this.horizon.loadAccount(kp.publicKey()), '[submitSwap]', 12000)
      const builder = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.networkPassphrase, timebounds: await this.timebounds() })
      const to = params.to
      if (to !== 'native' && to.issuer !== kp.publicKey()) {
        const held = (account.balances as any[]).some((b) => b.asset_code === to.code && b.asset_issuer === to.issuer)
        if (!held) builder.addOperation(Operation.changeTrust({ asset: toSdkAsset(to) }))
      }
      builder.addOperation(Operation.pathPaymentStrictSend({
        sendAsset: toSdkAsset(params.from),
        sendAmount: params.sendAmount,
        destination: kp.publicKey(),
        destAsset: toSdkAsset(to),
        destMin: params.minReceive,
        path: params.path.map(toSdkAsset),
      }))
      const tx = builder.build()
      tx.sign(kp)
      const result: any = await withTimeout(this.horizon.submitTransaction(tx), '[submitSwap]', 20000)
      this.invalidateBalance(kp.publicKey())
      const received = swapReceived(result?.result_xdr)
      return received ? { hash: result.hash, received } : { hash: result.hash }
    } catch (err: any) {
      return { error: swapErrorText(err) }
    }
  }

  /**
   * Add a token (open a trustline) or remove it (limit 0). Removing needs a
   * zero balance. Each trustline locks 0.5 XLM of reserve while it exists.
   */
  async changeTrust(params: { sourceSecret: string; code: string; issuer: string; remove?: boolean }): Promise<{ hash: string } | { error: string; unconfirmedHash?: string }> {
    try {
      const kp = Keypair.fromSecret(params.sourceSecret)
      const account = await withTimeout(this.horizon.loadAccount(kp.publicKey()), '[changeTrust]', 12000)
      const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.networkPassphrase, timebounds: await this.timebounds() })
        .addOperation(Operation.changeTrust({ asset: new Asset(params.code, params.issuer), ...(params.remove ? { limit: '0' } : {}) }))
        .build()
      tx.sign(kp)
      const result = await withTimeout(this.horizon.submitTransaction(tx), '[changeTrust]', 20000)
      this.invalidateBalance(kp.publicKey())
      return { hash: result.hash }
    } catch (err: any) {
      return { error: horizonErrorText(err) }
    }
  }

  /**
   * Whether `account` can receive `code:issuer`: it holds an authorized
   * trustline (or is the issuer itself). 'missing' when the account doesn't
   * exist yet.
   */
  async acceptsToken(account: string, code: string, issuer: string): Promise<'yes' | 'no_trustline' | 'not_authorized' | 'missing'> {
    if (account === issuer) return 'yes'
    try {
      const a: any = await withTimeout(this.horizon.loadAccount(account), '[acceptsToken]', 12000)
      const line = (a.balances as any[]).find((b) => b.asset_code === code && b.asset_issuer === issuer)
      if (!line) return 'no_trustline'
      return line.is_authorized === false ? 'not_authorized' : 'yes'
    } catch (e: any) {
      const status = e?.response?.status ?? e?.response?.statusCode
      if (status === 404 || e?.name === 'NotFoundError') return 'missing'
      throw e
    }
  }

  /**
   * The issuer account's home_domain (where it publishes stellar.toml), or
   * null if it has none. Null too when the issuer doesn't exist; check with
   * accountExists when that matters.
   */
  async issuerHomeDomain(issuer: string): Promise<string | null> {
    try {
      const a: any = await withTimeout(this.horizon.loadAccount(issuer), '[issuerHomeDomain]', 12000)
      return a.home_domain || null
    } catch {
      return null
    }
  }

  async submitCreateAccount(params: {
    sourceSecret: string
    destination: string
    amount: string
    /** Told the transaction hash right before it is sent. */
    beforeSend?: (hash: string) => void
  }): Promise<{ hash: string } | { error: string; unconfirmedHash?: string }> {
    try {
      const sourceKp = Keypair.fromSecret(params.sourceSecret)
      const sourcePub = sourceKp.publicKey()

      // Verify source exists on Horizon
      let sourceAccount
      try {
        sourceAccount = await withTimeout(this.horizon.loadAccount(sourcePub), '[submitCreateAccount]', 12000)
      } catch (e: any) {
        if (typeof e?.message === 'string' && e.message.includes('timed out')) {
          return { error: e.message }
        }
        return { error: 'Source account not found — fund it first' }
      }

      const checkAmount = parseFloat(params.amount)
      if (checkAmount < 1) {
        return { error: 'First top-up must be at least 1 XLM to create the account' }
      }

      const builder = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
        timebounds: await this.timebounds(),
      }).addOperation(
        Operation.createAccount({
          destination: params.destination,
          startingBalance: params.amount,
        }),
      )

      const tx = builder.build()
      tx.sign(sourceKp)
      const result = await this.submitClassic(tx, '[submitCreateAccount]', params.beforeSend)
      return result
    } catch (err: any) {
      return { error: horizonErrorText(err) }
    }
  }

  async waitForAccount(publicKey: string, timeoutMs = 15000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await this.accountExists(publicKey)) return true
      await new Promise(r => setTimeout(r, 1000))
    }
    return false
  }

  async fundAccount(publicKey: string, retries = 2): Promise<boolean> {
    const exists = await this.accountExists(publicKey)
    if (exists) return true

    if (!this.friendbotUrl) {
      logger.warn('Friendbot only available on testnet')
      return false
    }

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        logger.warn(`Friendbot retry ${attempt}/${retries}...`)
        await new Promise(r => setTimeout(r, 2000))
      }

      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 30000)
        const response = await fetch(`${this.friendbotUrl}?addr=${publicKey}`, {
          signal: controller.signal,
        })
        clearTimeout(timer)

        if (!response.ok) {
          const text = await response.text()
          logger.warn('Friendbot error:', text)
          if (text.includes('already') || text.includes('exist')) return true
          // A gateway error or slow response can still have funded the
          // account — check before retrying or reporting failure.
          if (await this.accountExists(publicKey)) return true
          continue
        }

        const data = await response.json()
        if (!data.hash) continue

        for (let i = 0; i < 10; i++) {
          try {
            await withTimeout(this.horizon.loadAccount(publicKey), '[fundAccount]', 12000)
            return true
          } catch { await new Promise(r => setTimeout(r, 1000)) }
        }
        return true
      } catch (e: any) {
        if (e.name === 'AbortError') {
          logger.warn('Friendbot timed out — account may still be funding')
          if (await this.accountExists(publicKey).catch(() => false)) return true
          continue
        }
        logger.warn('Friendbot failed:', e.message)
      }
    }
    // The last request may have funded the account after we stopped waiting.
    for (let i = 0; i < 5; i++) {
      if (await this.accountExists(publicKey).catch(() => false)) return true
      await new Promise(r => setTimeout(r, 2000))
    }
    return false
  }

  // ── Soroban Contract Operations (RPC) ─────────────────────────

  deviceHashScVal(sha256Hex: string): xdr.ScVal {
    return xdr.ScVal.scvBytes(Buffer.from(sha256Hex, 'hex'))
  }

  walletAddressScVal(stellarPublicKey: string): xdr.ScVal {
    return Address.fromString(stellarPublicKey).toScVal()
  }

  async ensureAccountFunded(publicKey: string): Promise<boolean> {
    const exists = await this.accountExists(publicKey)
    if (exists) return true
    const funded = await this.fundAccount(publicKey)
    if (!funded) {
      return this.waitForAccount(publicKey, 30000)
    }
    return this.waitForAccount(publicKey)
  }

  async invokeContract(params: InvokeParams): Promise<string> {
    const sourceKp = Keypair.fromSecret(params.signerSecret)
    const sourcePub = sourceKp.publicKey()
    logger.debug(`[invokeContract] source=${sourcePub.slice(0, 8)}... method=${params.method} network=${this.network}`)

    const funded = await this.ensureAccountFunded(sourcePub)
    if (!funded) {
      logger.warn(
        `Account ${sourcePub.slice(0, 8)}... not confirmed on ${this.network} — ` +
        `attempting transaction anyway.`
      )
    }

    // Obtain the sequence from Horizon, or use a pre-loaded account.
    let account
    if (params.sourceAccount) {
      account = params.sourceAccount
    } else {
      try {
        account = await this.horizon.loadAccount(sourcePub)
      } catch (e: any) {
        throw new Error(`Could not load source account from Horizon: ${e?.message || 'unknown error'}`)
      }
    }

    const contract = new Contract(params.contractId)
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
      timebounds: await this.timebounds(),
    })
      .addOperation(contract.call(params.method, ...params.args))
      .build()

    const txXdr = tx.toXDR()
    if (IS_DEV) {
      logger.debug(`[invokeContract] tx XDR: ${txXdr.substring(0, 80)}...`)
    }

    // ── Simulate + Assemble (dApp skill pattern) ───────────────────
    // Use simulateTransaction + assembleTransaction instead of the legacy
    // prepareTransaction flow.  This avoids the TimeBounds conflict that
    // occurs when cloneFrom + setTimeout try to overwrite bounds already
    // present on the prepared transaction.
    let simulation: any
    try {
      simulation = await withTimeout(this.soroban.simulateTransaction(tx), `[invokeContract ${params.method}]`, 20000)
      if (IS_DEV) {
        logger.debug(`[invokeContract] simulateTransaction OK for ${params.method}`)
      }
    } catch (e: any) {
      const errMsg = typeof e === 'object' ? (e?.message ?? e?.data ?? JSON.stringify(e)) : String(e)
      logger.error(`[invokeContract] simulateTransaction failed for ${params.method}`, {
        error: errMsg,
        xdrPrefix: txXdr.substring(0, 80),
        source: sourcePub.slice(0, 8) + '...',
      })
      throw new Error(`Transaction simulation failed: ${errMsg}`)
    }

    if (rpc.Api.isSimulationError(simulation)) {
      logger.error(`[invokeContract] simulation error for ${params.method}`, simulation.error)
      throw new Error(`Simulation error: ${simulation.error}`)
    }

    let prepared: any
    try {
      const assembled = rpc.assembleTransaction(tx, simulation)
      prepared = assembled.build()
      if (IS_DEV) {
        logger.debug(`[invokeContract] assembleTransaction OK for ${params.method}`)
      }
    } catch (e: any) {
      const errMsg = typeof e === 'object' ? (e?.message ?? e?.data ?? JSON.stringify(e)) : String(e)
      logger.error(`[invokeContract] assembleTransaction failed for ${params.method}`, {
        error: errMsg,
      })
      throw new Error(`Transaction assembly failed: ${errMsg}`)
    }

    // Outside the try blocks: they reword errors, and this one is shown as is.
    assertRequestedCall(prepared, params, sourcePub)

    // ── Sign auth entries (if any) ─────────────────────────────────
    // The simulation may return unsigned auth entries for contracts that
    // call require_auth().  We sign them with the source keypair, then
    // rebuild the operation with the signed auth entries — WITHOUT calling
    // setTimeout or cloneFrom (which caused the TimeBounds conflict).
    try {
      const env = xdr.TransactionEnvelope.fromXDR(prepared.toXDR(), 'base64')
      const ops = env.v1().tx().operations()
      const invokeBody = ops[0].body().value() as xdr.InvokeHostFunctionOp
      const authEntries = Array.from(invokeBody.auth())
      if (IS_DEV) logger.debug(`[invokeContract] auth entries:`, authEntries.length)
      if (authEntries.length > 0) {
        // Take the ledger sequence from the simulation we already have, not
        // from getLatestLedger(): that call decodes the whole ledger header,
        // so a header format the installed SDK predates (Testnet's
        // StellarValueType 3) fails every signed call with "XDR Read Error:
        // unknown StellarValueType member for value 3".
        const sequence = Number(simulation.latestLedger)
        if (!Number.isInteger(sequence) || sequence <= 0) {
          throw new Error('simulation returned no latestLedger')
        }
        const validUntil = sequence + 10
        if (IS_DEV) logger.debug(`[invokeContract] signing ${authEntries.length} auth entries, validUntil=${validUntil}`)
        const signed = await Promise.all(
          authEntries.map((entry: any) =>
            authorizeEntry(entry, sourceKp, validUntil, this.networkPassphrase)
          )
        )

        // Rebuild with signed auth — use the *original* TransactionBuilder
        // (not cloneFrom) and attach the sorobanData from the assembled tx.
        const sorobanData = env.v1().tx().ext().sorobanData()
        const newOp = Operation.invokeHostFunction({
          func: invokeBody.hostFunction(),
          auth: signed,
        })
        // CRITICAL: reuse the assembled transaction's fee and its EXACT
        // sequence number. The assembled fee includes the Soroban resource fee
        // (often >> BASE_FEE); rebuilding with BASE_FEE produces an underfunded
        // tx that the network rejects at submission with no errorResultXdr.
        // Reloading the account from Horizon would also desync the sequence.
        // We read the fee + seqNum straight off the assembled envelope and
        // seed a new Account at (seqNum - 1) so the builder increments it back
        // to the assembled value.
        const assembledFee = prepared.fee
        const assembledSeq = env.v1().tx().seqNum().toString()
        const rebuildSeq = (BigInt(assembledSeq) - 1n).toString()
        const rebuildAccount = new Account(sourcePub, rebuildSeq)
        prepared = new TransactionBuilder(rebuildAccount, {
          fee: assembledFee,
          networkPassphrase: this.networkPassphrase,
          sorobanData,
          timebounds: await this.timebounds(),
        })
          .addOperation(newOp)
          .build()
        if (IS_DEV) {
          logger.debug(`[invokeContract] signed ${signed.length} auth entr${signed.length === 1 ? 'y' : 'ies'} for ${params.method}`)
        }
      }
    } catch (e: any) {
      const errMsg = typeof e === 'object' ? (e?.message ?? e?.data ?? JSON.stringify(e)) : String(e)
      logger.error(`[invokeContract] auth signing failed for ${params.method}`, {
        error: errMsg,
        xdrPrefix: txXdr.substring(0, 80),
        source: sourcePub.slice(0, 8) + '...',
      })
      throw new Error(`Transaction auth signing failed: ${errMsg}`)
    }

    prepared.sign(sourceKp)
    params.beforeSend?.(Buffer.from(prepared.hash()).toString('hex'))

    let sendResult: any
    try {
      sendResult = await withTimeout(this.soroban.sendTransaction(prepared), `[invokeContract ${params.method}]`, 20000)
    } catch (e: any) {
      const errMsg = typeof e === 'object' ? (e?.message ?? e?.data ?? JSON.stringify(e)) : String(e)
      logger.error(`[invokeContract] sendTransaction failed for ${params.method}`, {
        error: errMsg,
        source: sourcePub.slice(0, 8) + '...',
      })
      // No answer is not a refusal: the transaction may still be applied.
      throw unconfirmed(`Failed to submit transaction: ${errMsg}`, Buffer.from(prepared.hash()).toString('hex'))
    }

    const hash = sendResult.hash

    // Not queued by the network, so it can't be applied.
    if (sendResult.status === 'TRY_AGAIN_LATER') throw new Error('The Stellar network is busy. Nothing was sent. Try again in a moment.')

    if (sendResult.status === 'ERROR') {
      const errXdr = sendResult.errorResultXdr
      logger.warn(`[invokeContract] sendTransaction ERROR for ${params.method}`, {
        hash,
        errorResultXdr: errXdr,
      })
      // Refused as a whole (fee, sequence, signature): it never ran and can't be applied.
      const txCode = sendResult.errorResult?.result?.()?.switch?.()?.name
      if (txCode && txCode !== 'txFailed') {
        throw Object.assign(new Error(`Transaction error: ${txCode}`), txCode === 'txInsufficientBalance' ? { feeNeededXlm: Number(prepared.fee) / 1e7 } : {})
      }
      // Network rejected at submission stage. Decode the rejection so the
      // caller can distinguish already-registered (#3/#4) from real failures
      // instead of silently proceeding.
      let rejection = 'Transaction rejected by network'
      if (errXdr) {
        try {
          const txRes: any = xdr.TransactionResult.fromXDR(errXdr, 'base64')
          const opResults = txRes.result().value()
          const opRes = opResults?.[0]
          const opCode = opRes?.switch?.()?.name ?? opRes?.switch?.name
          if (opCode === 'opINNER') {
            const inner = opRes.value()
            const innerVal = inner?.value?.() ?? inner?.value
            const errSwitch = innerVal?.switch?.()?.name ?? innerVal?.switch?.name ?? 'unknown'
            if (errSwitch === 'scHostError') {
              const hostErr = innerVal.value()
              const code = hostErr?.value?.()?.value ?? hostErr?.code
              rejection = `Error(Contract, #${String(code)})`
            } else if (errSwitch === 'scContractError') {
              const contractCode = innerVal.value()
              rejection = `Error(Contract, #${String(contractCode)})`
            } else {
              rejection = `Operation error: ${errSwitch}`
            }
          } else {
            rejection = `Transaction error: ${opCode}`
          }
        } catch (e: any) {
          logger.warn(`[invokeContract] could not decode rejection for ${params.method}:`, e?.message)
        }
      } else {
        // No error XDR — poll briefly; the tx may still be pending.
        for (let i = 0; i < 15; i++) {
          const r: any = await withTimeout(this.soroban.getTransaction(hash), '[invokeContract getTransaction]', 15000)
          if (r.status === 'SUCCESS') return hash
          if (r.status === 'FAILED') {
            rejection = `Transaction failed: ${r.resultString || 'no details'}`
            break
          }
          await new Promise(res => setTimeout(res, 1000))
        }
      }
      throw new Error(rejection)
    }

    // Fire-and-forget: returns hash immediately, no polling.
    // Callers that need finality should use invokeContractAndWait or txMonitor.
    return hash
  }

  async invokeContractAndWait(params: InvokeParams): Promise<string> {
    const hash = await this.invokeContract(params)

    for (let i = 0; i < 60; i++) {
      const result: any = await withTimeout(this.soroban.getTransaction(hash), '[invokeContractAndWait getTransaction]', 15000)
        .catch((e: any) => { throw unconfirmed(e?.message ?? String(e), hash) })
      if (result.status === 'SUCCESS') {
        return hash
      }
      if (result.status === 'FAILED') {
        let msg = 'Transaction failed'
        try {
          const txRes: any = result.resultXdr
          const r = txRes.result()
          const opResults = r.value()
          const opRes = opResults[0]
          const opCode = opRes.switch().name
          if (opCode === 'opINNER') {
            const inner = opRes.value()
            msg = `Contract error: ${inner.value()?.switch()?.name ?? inner.switch().name}`
          } else {
            msg = `Operation error: ${opCode}`
          }
        } catch (_) {}
        logger.error(`[invokeContractAndWait] transaction FAILED for ${params.method}`, { hash, msg })
        throw new Error(msg)
      }
      await new Promise(r => setTimeout(r, 1000))
    }

    throw unconfirmed('Transaction timed out after 60s', hash)
  }

  async getTransactionStatus(hash: string): Promise<{
    status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND'
    returnValue?: xdr.ScVal
    error?: string
  }> {
    const r: any = await withTimeout(this.soroban.getTransaction(hash), '[getTransactionStatus]', 15000)
    return {
      status: r.status,
      returnValue: r.returnValue,
      error: r.status === 'FAILED' ? (r.resultString || 'Transaction failed') : undefined,
    }
  }

  async loadSourceAccount(publicKey: string): Promise<any> {
    return withTimeout(this.horizon.loadAccount(publicKey), '[loadSourceAccount]', 10000)
  }

  async getPaymentStatus(hash: string): Promise<'confirmed' | 'failed' | 'not_found'> {
    try {
      const tx: any = await withTimeout(
        (async () => (await this.horizon.transactions().transaction(hash)) as any)(),
        '[getPaymentStatus]',
        10000,
      )
      if (!tx) return 'not_found'
      return tx.successful ? 'confirmed' : 'failed'
    } catch (e: any) {
      if (e?.response?.status === 404 || e?.name === 'NotFoundError') return 'not_found'
      // Couldn't ask: that says nothing about the payment.
      throw e
    }
  }

  /**
   * The most this contract call can cost in XLM, from a simulation. Stellar
   * refunds what isn't used, so the final fee is usually lower.
   */
  async estimateContractFee(params: ReadParams): Promise<number> {
    const account = await withTimeout(this.horizon.loadAccount(params.source), '[estimateContractFee]', 10000)
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.networkPassphrase, timebounds: await this.timebounds() })
      .addOperation(new Contract(params.contractId).call(params.method, ...params.args))
      .build()
    const sim = await withTimeout(this.soroban.simulateTransaction(tx), `[estimateContractFee ${params.method}]`, 20000)
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error)
    return (Number(sim.minResourceFee) + Number(BASE_FEE)) / 1e7
  }

  async readContract(params: ReadParams): Promise<xdr.ScVal> {
    const exists = await this.accountExists(params.source)
    if (!exists) {
      throw new Error(`Account ${params.source.slice(0, 8)}... does not exist on-chain`)
    }

    // Horizon is the source of the account sequence. Do not block contract
    // reads on `rpc.getAccount`, which is inconsistently supported by RPC
    // providers for classic accounts.
    const account = await withTimeout(this.horizon.loadAccount(params.source), '[readContract]', 10000)
    const contract = new Contract(params.contractId)

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
      timebounds: await this.timebounds(),
    })
      .addOperation(contract.call(params.method, ...params.args))
      .build()

    const txXdr = tx.toXDR()
    if (IS_DEV) {
      logger.debug(`[readContract] tx XDR: ${txXdr.substring(0, 80)}...`)
    }

    const sim = await withTimeout(this.soroban.simulateTransaction(tx), `[readContract ${params.method}]`, 20000)

    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(sim.error)
    }

    if (!sim.result) {
      throw new Error('Simulation returned no result')
    }

    return sim.result.retval
  }

  async getAccountTransactions(publicKey: string, limit = 20): Promise<Transaction[]> {
    try {
      const records: any[] = []
      let cursor: string | undefined
      for (let i = 0; i < 3 && records.length < limit; i++) {
        const builder = this.horizon.transactions().forAccount(publicKey).order('desc').limit(limit)
        if (cursor) builder.cursor(cursor)
        const page: any = await withTimeout(
          (async () => (await builder.call()) as any)(),
          '[getAccountTransactions]',
          15000,
        )
        records.push(...page.records)
        cursor = page.records[page.records.length - 1]?.paging_token
      }
      return records.slice(0, limit).map((tx: any) => ({
        id: tx.hash,
        stellarTxHash: tx.hash,
        merchantId: tx.source_account,
        merchantName: tx.memo_type === 'text' ? (tx.memo || 'Stellar TX') : 'Stellar TX',
        userId: publicKey,
        deviceId: tx.source_account,
        amountCents: 0,
        assetCode: 'XLM' as AssetCode,
        status: tx.successful ? 'confirmed' : 'failed',
        errorMessage: tx.successful ? null : 'Transaction failed',
        createdAt: tx.created_at,
      }))
    } catch {
      return []
    }
  }

  async registerDevice(params: RegisterDeviceParams): Promise<string> {
    const sourceKp = Keypair.fromSecret(params.walletSecret)
    const sourcePub = sourceKp.publicKey()
    const walletScVal = Address.fromString(sourcePub).toScVal()
    const hashScVal = xdr.ScVal.scvBytes(Buffer.from(params.deviceHashHex, 'hex'))

    return this.invokeContractAndWait({
      contractId: params.contractId,
      method: 'register',
      args: [hashScVal, walletScVal],
      signerSecret: params.walletSecret,
    })
  }
}

export function createService(): StellarService {
  try {
    const config = require('@/constants/config').Config
    const stellarNetworkConfig = require('@/constants/config').stellarNetwork
    const network: 'testnet' | 'mainnet' = stellarNetworkConfig === 'mainnet' ? 'mainnet' : 'testnet'
    logger.debug(`[StellarService] Creating service for ${network}`)
    return new StellarService({
      network,
      sorobanRpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
    })
  } catch (e) {
    logger.warn('[StellarService] Failed to load config, defaulting to testnet:', e)
    return new StellarService({ network: 'testnet' })
  }
}

export const stellarService = createService()
