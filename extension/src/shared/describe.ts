import { Address, scValToNative, StrKey, TransactionBuilder, xdr, type FeeBumpTransaction, type Transaction } from '@stellar/stellar-sdk'
import { parseAuthPreimage } from './signing'

/** Plain-language rows the approval window shows before anything is signed. */
export interface Described {
  title: string
  rows: { label: string; value: string; mono?: boolean }[]
  warnings: string[]
}

const short = (s: string) => (s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-6)}` : s)
/** '12.5000000' → '12.5' */
const amt = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s)
const stroopsToXlm = (s: string | number) => (Number(s) / 1e7).toLocaleString(undefined, { maximumFractionDigits: 7 })
const code = (a: { isNative(): boolean; getCode(): string }) => (a.isNative() ? 'XLM' : a.getCode())
/** A fee above this (in stroops) is far more than any normal transaction needs. */
export const HIGH_FEE_STROOPS = 10_000_000 // 1 XLM

/** "in 5 minutes", "on 21 Dec 2026, 10:00" or a warning-worthy null for no expiry. */
function expiry(maxTime: string | undefined, now: number): string | null {
  const t = Number(maxTime ?? 0) * 1000
  if (!t) return null
  const mins = Math.round((t - now) / 60_000)
  if (mins < 0) return 'Already expired'
  if (mins < 60) return mins <= 1 ? 'Within a minute' : `In ${mins} minutes`
  return new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function nativeArg(v: xdr.ScVal): string {
  try {
    const n = scValToNative(v)
    return JSON.stringify(n, (_k, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Uint8Array ? Buffer.from(x).toString('hex') : x))
  } catch {
    return v.switch().name
  }
}

function describeInvocation(fn: xdr.SorobanAuthorizedFunction | xdr.HostFunction): { label: string; value: string }[] {
  const name = fn.switch().name
  if (name === 'sorobanAuthorizedFunctionTypeContractFn' || name === 'hostFunctionTypeInvokeContract') {
    const args = (fn as xdr.SorobanAuthorizedFunction).contractFn?.() ?? (fn as xdr.HostFunction).invokeContract()
    const contract = Address.fromScAddress(args.contractAddress()).toString()
    const fnName = args.functionName().toString()
    return [
      { label: 'Contract', value: contract },
      { label: 'Function', value: fnName },
      ...args.args().map((a, i) => ({ label: `Argument ${i + 1}`, value: nativeArg(a) })),
    ]
  }
  return [{ label: 'Action', value: name.replace(/^.*Type/, '') }]
}

/** Functions that move or allow moving someone's tokens. */
const MOVES_FUNDS = new Set(['transfer', 'transfer_from', 'approve', 'burn', 'burn_from', 'clawback'])

/**
 * Every call in an authorization tree, depth first: the top call and each
 * nested one, with its arguments. Signing authorizes all of them, so all of
 * them are shown. A token call that moves this wallet's funds is flagged.
 */
function describeTree(inv: xdr.SorobanAuthorizedInvocation, myAddress: string | undefined, rows: Described['rows'], warnings: string[], depth = 0, prefix = ''): void {
  if (depth > 8) { warnings.push('The authorization is nested too deep to show in full. Rejecting is recommended.'); return }
  const label = prefix || 'Call'
  const r = describeInvocation(inv.function())
  r.forEach((x) => rows.push({ label: x.label === 'Contract' ? label : `${label} · ${x.label}`, value: x.value, mono: true }))
  const fn = inv.function()
  if (fn.switch().name === 'sorobanAuthorizedFunctionTypeContractFn') {
    const c = fn.contractFn()
    const name = c.functionName().toString()
    const from = c.args()[0] ? nativeArg(c.args()[0]).replace(/"/g, '') : ''
    if (MOVES_FUNDS.has(name) && (!myAddress || from === myAddress)) {
      warnings.push(`${label} runs ${name} on ${short(Address.fromScAddress(c.contractAddress()).toString())}${myAddress ? ' from your wallet' : ''}: check the amount and recipient.`)
    }
  } else {
    warnings.push(`${label} creates a contract. Only approve if you expected it.`)
  }
  inv.subInvocations().forEach((sub, i) => describeTree(sub, myAddress, rows, warnings, depth + 1, `${label} › ${i + 1}`))
}

const flagNames = (f: number | undefined) => {
  if (!f) return ''
  const names = [[1, 'auth required'], [2, 'auth revocable'], [4, 'auth immutable'], [8, 'clawback enabled']] as const
  return names.filter(([b]) => f & b).map(([, n]) => n).join(', ')
}

export function describeTransaction(txXdr: string, passphrase: string, myAddress: string, now = Date.now()): Described {
  let tx: Transaction | FeeBumpTransaction
  try {
    tx = TransactionBuilder.fromXDR(txXdr, passphrase)
  } catch {
    return { title: 'Unreadable transaction', rows: [], warnings: ['This is not a valid transaction for the selected network. Rejecting is recommended.'] }
  }
  const warnings: string[] = []
  const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx
  const rows: Described['rows'] = [
    { label: 'Source account', value: inner.source, mono: true },
    { label: 'Max fee', value: `${stroopsToXlm(tx.fee)} XLM` },
  ]
  if (inner.source !== myAddress) warnings.push(`The transaction's source account (${short(inner.source)}) is not your wallet.`)
  if (Number(tx.fee) > HIGH_FEE_STROOPS) warnings.push(`The fee can be up to ${stroopsToXlm(tx.fee)} XLM, far more than a normal transaction needs.`)
  const expires = expiry(inner.timeBounds?.maxTime, now)
  if (expires) rows.push({ label: 'Expires', value: expires })
  else warnings.push('This transaction never expires: it stays valid if someone holds on to it and submits it later.')
  if (inner.memo && inner.memo.type !== 'none') rows.push({ label: 'Memo', value: String(inner.memo.value) })

  inner.operations.forEach((op, i) => {
    const n = inner.operations.length > 1 ? ` ${i + 1}` : ''
    const source = op.source && op.source !== inner.source ? ` (from ${short(op.source)})` : ''
    switch (op.type) {
      case 'payment':
        rows.push({ label: `Payment${n}${source}`, value: `${amt(op.amount)} ${code(op.asset)} → ${op.destination}` })
        break
      case 'pathPaymentStrictReceive':
        rows.push({ label: `Swap and pay${n}${source}`, value: `Up to ${amt(op.sendMax)} ${code(op.sendAsset)} → exactly ${amt(op.destAmount)} ${code(op.destAsset)} to ${op.destination}` })
        break
      case 'pathPaymentStrictSend':
        rows.push({ label: `Swap and pay${n}${source}`, value: `${amt(op.sendAmount)} ${code(op.sendAsset)} → at least ${amt(op.destMin)} ${code(op.destAsset)} to ${op.destination}` })
        break
      case 'manageSellOffer':
      case 'createPassiveSellOffer':
        rows.push({ label: `Sell offer${n}`, value: `${amt(op.amount)} ${code(op.selling)} for ${code(op.buying)} at ${op.price}` })
        break
      case 'manageBuyOffer':
        rows.push({ label: `Buy offer${n}`, value: `${amt(op.buyAmount)} ${code(op.buying)} with ${code(op.selling)} at ${op.price}` })
        break
      case 'createAccount':
        rows.push({ label: `Create account${n}`, value: `${amt(op.startingBalance)} XLM → ${op.destination}` })
        break
      case 'changeTrust':
        rows.push({ label: `Trust asset${n}`, value: 'code' in op.line ? `${op.line.getCode()} (limit ${op.limit})` : 'liquidity pool' })
        break
      case 'invokeHostFunction':
        rows.push({ label: `Contract call${n}`, value: '' })
        for (const r of describeInvocation(op.func)) rows.push({ ...r, mono: true })
        ;(op.auth ?? []).forEach((a, k) => {
          const who = a.credentials().switch().name === 'sorobanCredentialsSourceAccount'
            ? 'signed with this transaction'
            : `signed separately by ${short(Address.fromScAddress(a.credentials().address().address()).toString())}`
          rows.push({ label: `Authorization ${k + 1}`, value: who })
          describeTree(a.rootInvocation(), myAddress, rows, warnings, 0, `Authorization ${k + 1}`)
        })
        break
      case 'setOptions': {
        const parts: string[] = []
        if (op.signer) {
          const s = op.signer as { ed25519PublicKey?: string; sha256Hash?: unknown; preAuthTx?: unknown; ed25519SignedPayload?: string; weight?: number }
          const key = s.ed25519PublicKey ?? s.ed25519SignedPayload ?? (s.sha256Hash ? 'hash signer' : s.preAuthTx ? 'pre-authorized tx' : 'signer')
          parts.push(s.weight === 0 ? `Remove signer ${key}` : `Add signer ${key} (weight ${s.weight ?? '?'})`)
          if (s.weight !== 0) warnings.push(`This adds ${short(String(key))} as a signer on the account. Whoever holds that key can then move your funds.`)
        }
        if (op.masterWeight !== undefined) {
          parts.push(`Master key weight ${op.masterWeight}`)
          if (op.masterWeight === 0) warnings.push('This disables your own key on the account. You could lose access.')
        }
        if (op.lowThreshold !== undefined || op.medThreshold !== undefined || op.highThreshold !== undefined) {
          parts.push(`Thresholds low ${op.lowThreshold ?? '–'} / medium ${op.medThreshold ?? '–'} / high ${op.highThreshold ?? '–'}`)
          warnings.push('This changes how many signatures the account needs.')
        }
        if (op.setFlags) parts.push(`Set flags: ${flagNames(op.setFlags)}`)
        if (op.clearFlags) parts.push(`Clear flags: ${flagNames(op.clearFlags)}`)
        if (op.homeDomain !== undefined) parts.push(`Home domain ${op.homeDomain || '(cleared)'}`)
        if (op.inflationDest) parts.push(`Inflation destination ${op.inflationDest}`)
        rows.push({ label: `Account settings${n}${source}`, value: parts.join(' · ') || 'No visible change' })
        break
      }
      case 'createClaimableBalance':
        rows.push({ label: `Claimable balance${n}${source}`, value: `${amt(op.amount)} ${code(op.asset)} claimable by ${op.claimants.map((c) => c.destination).join(', ')}` })
        if (op.claimants.some((c) => c.destination !== myAddress)) warnings.push('This sets aside funds that another account can claim.')
        break
      case 'claimClaimableBalance':
        rows.push({ label: `Claim balance${n}`, value: op.balanceId, mono: true })
        break
      case 'manageData':
        rows.push({ label: `Account data${n}`, value: `${op.name} = ${op.value == null ? '(deleted)' : Buffer.from(op.value as Buffer).toString('utf8')}` })
        break
      case 'setTrustLineFlags':
        rows.push({ label: `Trustline flags${n}`, value: `${code(op.asset)} for ${op.trustor}` })
        break
      case 'clawback':
        rows.push({ label: `Clawback${n}`, value: `${amt(op.amount)} ${code(op.asset)} from ${op.from}` })
        warnings.push('This takes tokens back from an account.')
        break
      case 'liquidityPoolDeposit':
        rows.push({ label: `Pool deposit${n}`, value: `Up to ${amt(op.maxAmountA)} and ${amt(op.maxAmountB)} into pool ${short(op.liquidityPoolId)}` })
        break
      case 'liquidityPoolWithdraw':
        rows.push({ label: `Pool withdrawal${n}`, value: `${amt(op.amount)} shares from pool ${short(op.liquidityPoolId)}` })
        break
      case 'beginSponsoringFutureReserves':
      case 'endSponsoringFutureReserves':
        rows.push({ label: `Sponsorship${n}${source}`, value: op.type })
        warnings.push('This changes who pays reserves for account entries. Only approve if you expected it.')
        break
      case 'accountMerge':
        rows.push({ label: `Merge account${n}`, value: `All XLM → ${op.destination}` })
        warnings.push('This closes the account and sends every lumen to another address.')
        break
      default:
        if (String(op.type).startsWith('revoke')) {
          rows.push({ label: `Sponsorship${n}${source}`, value: op.type })
          warnings.push('This changes who pays reserves for account entries. Only approve if you expected it.')
          break
        }
        rows.push({ label: `Operation${n}`, value: op.type })
        warnings.push(`Noir can't show what the operation "${op.type}" does. Reject unless you are sure.`)
    }
  })
  return { title: inner.operations.length === 1 ? 'Sign transaction' : `Sign transaction (${inner.operations.length} operations)`, rows, warnings }
}

export function describeAuthEntry(authEntry: string, myAddress?: string): Described {
  try {
    const auth = parseAuthPreimage(authEntry).sorobanAuthorization()
    const rows: Described['rows'] = []
    const warnings: string[] = []
    describeTree(auth.invocation(), myAddress, rows, warnings)
    rows.push({ label: 'Valid until ledger', value: String(auth.signatureExpirationLedger()) })
    return { title: 'Authorize a contract call', rows, warnings }
  } catch (e) {
    return { title: 'Unreadable authorization', rows: [], warnings: [String((e as Error).message)] }
  }
}

export const isAccount = (a: string) => StrKey.isValidEd25519PublicKey(a)
