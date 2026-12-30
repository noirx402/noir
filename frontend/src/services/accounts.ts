/**
 * Several accounts on one phone, like Freighter:
 *  - "Create account" derives the next SEP-0005 account (`m/44'/148'/N'`) from
 *    the active recovery phrase, so one phrase backs them all;
 *  - "Import wallet" adds an account from another phrase.
 *
 * Only the active account lives in the `wallet_keys` slot every screen reads
 * (walletService.loadKeys). The others are parked, each in its own SecureStore
 * entry `wallet_keys.<G…>`, together with that account's cards: its card-agent
 * keys (`x402.agent.<i>.*`, keyed by HD index, so two accounts would collide)
 * and its linked devices. Switching parks the active account and unparks the
 * chosen one; nothing is ever overwritten, so importing a second wallet no
 * longer loses the first one's keys.
 */
import { walletService, type WalletKeys, type WalletListItem } from '@/services/wallet'
import { StorageKeys, getItem, setItem, removeItem } from '@/services/storage'
import { secureGetItem, secureSetItem, secureDeleteItem } from '@/services/secureStorage'
import { clearPassword } from '@/services/appPassword'
import { useAppStore } from '@/store/useAppStore'
import { stellarService } from '@/services/stellar-service'
import { unlistedTransactions } from '@/lib/txFormat'
import type { Device, Transaction } from '@/types'

const AGENTS_INDEX_KEY = 'x402.agents.index'
const AGENT_FIELDS = ['secret', 'public', 'budget', 'created', 'label', 'device', 'nonce'] as const
const OLD_AGENT_KEYS = ['x402.agent.secret', 'x402.agent.public', 'x402.agent.budget', 'x402.agent.created']

export const parkedKeysKey = (pub: string) => `wallet_keys.${pub}`
export const parkedCardsKey = (pub: string) => `wallet_cards.${pub}`

/** The label a new wallet gets before the user names it. */
const DEFAULT_LABEL = 'My Wallet'

interface ParkedCards {
  /** SecureStore entries of this account's card agents, verbatim. */
  store: Record<string, string>
  devices: Device[]
  pendingTxHashes: string[]
  /** This phone's own Activity entries that Stellar doesn't list (failed, still pending). */
  transactions?: Transaction[]
  /** Network those entries and hashes belong to. */
  network?: string
}

/**
 * Agent indexes a removed account had used or revoked. Not secret, and kept
 * after a removal: if the account comes back, a revoked card key must never be
 * handed out again.
 */
const REMOVED_KEY = 'wallet_removed'
type RemovedAccounts = Record<string, Pick<WalletKeys, 'agentIndexNext' | 'retiredAgentIndexes'>>

async function withUsedAgentIndexes(keys: WalletKeys): Promise<WalletKeys> {
  const past = (await getItem<RemovedAccounts>(REMOVED_KEY))?.[keys.stellarPublic]
  if (!past) return keys
  return {
    ...keys,
    agentIndexNext: Math.max(keys.agentIndexNext ?? 2, past.agentIndexNext ?? 2),
    retiredAgentIndexes: [...new Set([...(keys.retiredAgentIndexes ?? []), ...(past.retiredAgentIndexes ?? [])])].sort((a, b) => a - b),
  }
}

/**
 * Account changes read, edit and write the same few entries, so they run one
 * at a time: two at once (a rename while Home refreshes the list) could drop
 * an account from the list.
 */
let queue: Promise<unknown> = Promise.resolve()
function oneAtATime<A extends unknown[], T>(fn: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
  return (...args) => {
    const run = queue.then(() => fn(...args))
    queue = run.catch(() => {})
    return run
  }
}

/**
 * `user.displayName` is the active account's label, everywhere a name goes
 * with an address (Receive, payment requests, card names). Only this file and
 * first-time setup change it.
 */
function showLabel(pub: string, label: string): void {
  const { user, setUser } = useAppStore.getState()
  if (user && user.stellarPublicKey === pub && label && user.displayName !== label) setUser({ ...user, displayName: label })
}

/** Every card-agent entry currently in SecureStore (the active account's). */
async function readCardEntries(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const put = async (k: string) => {
    const v = await secureGetItem(k)
    if (v != null) out[k] = v
  }
  await put(AGENTS_INDEX_KEY)
  for (const k of OLD_AGENT_KEYS) await put(k)
  let indexes: number[] = []
  try {
    const arr = JSON.parse(out[AGENTS_INDEX_KEY] ?? '[]')
    if (Array.isArray(arr)) indexes = arr.filter((n) => Number.isInteger(n))
  } catch { /* unreadable index: nothing more to carry */ }
  for (const i of indexes) for (const f of AGENT_FIELDS) await put(`x402.agent.${i}.${f}`)
  return out
}

/** Move the active account (keys + cards) into its parked slots. */
async function parkActive(): Promise<void> {
  const keys = await walletService.loadKeys()
  if (!keys) return
  const pub = keys.stellarPublic
  const entries = await readCardEntries()
  const { devices, pendingTxHashes, transactions, network } = useAppStore.getState()
  // Write both parked copies before clearing anything, so a crash midway
  // leaves the account recoverable from its parked slot.
  await setItem(parkedKeysKey(pub), keys)
  await setItem(parkedCardsKey(pub), { store: entries, devices, pendingTxHashes, transactions: unlistedTransactions(transactions), network } satisfies ParkedCards)
  for (const k of Object.keys(entries)) await secureDeleteItem(k)
}

/** Make `keys` the active account and bring back its cards, if it had any. */
async function activate(keys: WalletKeys): Promise<void> {
  const pub = keys.stellarPublic
  await walletService.saveKeys(await withUsedAgentIndexes(keys))
  const parked = await getItem<ParkedCards>(parkedCardsKey(pub))
  if (parked) {
    for (const [k, v] of Object.entries(parked.store ?? {})) await secureSetItem(k, v)
  }
  const s = useAppStore.getState()
  s.setDevices(parked?.devices ?? [])
  // Entries of the other network would be looked up on this one.
  const sameNetwork = !parked?.network || parked.network === s.network
  useAppStore.setState({ pendingTxHashes: (sameNetwork && parked?.pendingTxHashes) || [] })
  s.setTransactions((sameNetwork && parked?.transactions) || [])
  s.setBalance({ xlm: 0 })
  if (s.user) s.setUser({ ...s.user, stellarPublicKey: pub })
  // The active account's parked copies are stale from now on; drop them.
  await removeItem(parkedKeysKey(pub))
  await removeItem(parkedCardsKey(pub))
  const list = await walletService.getWalletList()
  const idx = list.findIndex((w) => w.stellarPublic === pub)
  if (idx >= 0) {
    await setItem(StorageKeys.ACTIVE_WALLET_INDEX, idx)
    showLabel(pub, list[idx].label)
  }
}

/** Lists the active account if it predates the account list (old installs). */
async function listActive(): Promise<void> {
  const keys = await walletService.loadKeys()
  if (!keys) return
  const list = await walletService.getWalletList()
  if (!list.some((w) => w.stellarPublic === keys.stellarPublic)) {
    await walletService.addWalletToList({
      label: keys.label || 'Account 1',
      stellarPublic: keys.stellarPublic,
      createdAt: new Date().toISOString(),
      accountIndex: keys.accountIndex ?? 0,
      rootPublic: keys.rootPublic,
    })
  }
  // Wallets made before the account list keep the name chosen during setup.
  const name = useAppStore.getState().user?.displayName?.trim()
  if (list.length <= 1 && name && name !== DEFAULT_LABEL && (list[0]?.label ?? keys.label ?? DEFAULT_LABEL) === DEFAULT_LABEL) {
    await rename(keys.stellarPublic, name)
  }
  const now = await walletService.getWalletList()
  const idx = now.findIndex((w) => w.stellarPublic === keys.stellarPublic)
  await setItem(StorageKeys.ACTIVE_WALLET_INDEX, Math.max(0, idx))
  if (idx >= 0) showLabel(keys.stellarPublic, now[idx].label)
}
export const ensureActiveListed = oneAtATime(listActive)

/**
 * The account number "Create account" uses on the active phrase: the lowest
 * one not on this phone. So a removed account comes back this way, and the
 * numbers stay close together for an import on another phone to find.
 */
export function nextAccountIndex(list: WalletListItem[], rootPublic: string, activeIndex = 0): number {
  const used = new Set(list.filter((w) => w.rootPublic === rootPublic || w.stellarPublic === rootPublic).map((w) => w.accountIndex ?? 0))
  used.add(activeIndex)
  let n = 0
  while (used.has(n)) n++
  return n
}

/**
 * Freighter-style "Create account": the next account on the active phrase.
 * Same recovery phrase backs it, so no new backup is needed.
 */
export const createAccount = oneAtATime(async (label?: string): Promise<WalletKeys> => {
  const active = await walletService.loadKeys()
  if (!active?.mnemonic) throw new Error('Set up a wallet first')
  await listActive()
  const root = active.rootPublic ?? (await walletService.deriveKeys(active.mnemonic, undefined, 0)).stellarPublic
  const list = await walletService.getWalletList()
  const n = nextAccountIndex(list, root, active.accountIndex ?? 0)
  const keys = await walletService.deriveKeys(active.mnemonic, label?.trim() || `Account ${n + 1}`, n)
  await parkActive()
  await walletService.addWalletToList({
    label: keys.label!, stellarPublic: keys.stellarPublic, createdAt: new Date().toISOString(), accountIndex: n, rootPublic: root,
  })
  await activate(keys)
  return keys
})

/** Add (or switch to) a wallet from another recovery phrase, keeping the current one. */
export const addImportedWallet = oneAtATime(async (keys: WalletKeys): Promise<void> => {
  const list = await walletService.getWalletList()
  const current = await walletService.loadKeys()
  if (current?.stellarPublic === keys.stellarPublic) {
    await listActive()
    return
  }
  if (current) {
    await listActive()
    await parkActive()
  }
  if (!list.some((w) => w.stellarPublic === keys.stellarPublic)) {
    await walletService.addWalletToList({
      label: keys.label || `Wallet ${list.length + 1}`,
      stellarPublic: keys.stellarPublic,
      createdAt: new Date().toISOString(),
      accountIndex: keys.accountIndex ?? 0,
      rootPublic: keys.rootPublic,
    })
  }
  // Re-importing a parked account: keep its cards (the parked copy is newer).
  const parked = await getItem<WalletKeys>(parkedKeysKey(keys.stellarPublic))
  await activate(parked ?? keys)
})

/** How many account numbers after the first an import looks at. */
export const IMPORT_SCAN = 5
const SCAN_TIMEOUT_MS = 8000

/**
 * The other accounts of a phrase being imported: those of the next few
 * SEP-0005 numbers that exist on this network. Without an answer in time it
 * returns what it knows; "Create account" still reaches every number.
 */
export async function findMoreAccounts(mnemonic: string): Promise<WalletKeys[]> {
  const candidates = await walletService.deriveAccounts(mnemonic, Array.from({ length: IMPORT_SCAN }, (_, i) => i + 1))
  const found = new Set<string>()
  const lookups = Promise.all(candidates.map((k) =>
    stellarService.accountExists(k.stellarPublic, 0).then((yes) => { if (yes) found.add(k.stellarPublic) }, () => {})))
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([lookups, new Promise((resolve) => { timer = setTimeout(resolve, SCAN_TIMEOUT_MS) })])
  clearTimeout(timer)
  return candidates.filter((k) => found.has(k.stellarPublic))
}

/** List accounts found by an import, without switching to them. Returns how many are new here. */
export const addFoundAccounts = oneAtATime(async (accounts: WalletKeys[]): Promise<number> => {
  let added = 0
  for (const k of accounts) {
    const list = await walletService.getWalletList()
    // Already here: leave its keys, name and cards alone.
    if (list.some((w) => w.stellarPublic === k.stellarPublic)) continue
    const label = `Account ${(k.accountIndex ?? 0) + 1}`
    // Keys first: an account is never listed without them.
    if (!(await getItem(parkedKeysKey(k.stellarPublic)))) {
      await setItem(parkedKeysKey(k.stellarPublic), await withUsedAgentIndexes({ ...k, label }))
    }
    await walletService.addWalletToList({
      label, stellarPublic: k.stellarPublic, createdAt: new Date().toISOString(), accountIndex: k.accountIndex, rootPublic: k.rootPublic,
    })
    added++
  }
  return added
})

/** Switch the active account. Its keys must be on this phone. */
export const switchAccount = oneAtATime(async (pub: string): Promise<void> => {
  const current = await walletService.loadKeys()
  if (current?.stellarPublic === pub) return
  const target = await getItem<WalletKeys>(parkedKeysKey(pub))
  if (!target) throw new Error("This account's keys aren't on this phone. Import its recovery phrase again.")
  await listActive()
  await parkActive()
  await activate(target)
})

async function rename(pub: string, label: string): Promise<void> {
  const name = label.trim().slice(0, 32)
  if (!name) return
  const list = await walletService.getWalletList()
  await setItem(StorageKeys.WALLET_LIST, list.map((w) => (w.stellarPublic === pub ? { ...w, label: name } : w)))
  const active = await walletService.loadKeys()
  if (active?.stellarPublic === pub) {
    await walletService.saveKeys({ ...active, label: name })
    showLabel(pub, name)
  } else {
    const parked = await getItem<WalletKeys>(parkedKeysKey(pub))
    if (parked) await setItem(parkedKeysKey(pub), { ...parked, label: name })
  }
}
export const renameAccount = oneAtATime(rename)

/** Hashes of every card on this phone, the active account's and the parked ones'. */
export const allCardHashes = oneAtATime(async (): Promise<string[]> => {
  const list = await walletService.getWalletList()
  const parked = await Promise.all(list.map((w) => getItem<ParkedCards>(parkedCardsKey(w.stellarPublic)).catch(() => null)))
  const devices = [...useAppStore.getState().devices, ...parked.flatMap((p) => p?.devices ?? [])]
  const stores = [await readCardEntries(), ...parked.map((p) => p?.store ?? {})]
  const ofAgents = stores.flatMap((s) => Object.entries(s).filter(([k]) => /^x402\.agent\.\d+\.device$/.test(k)).map(([, v]) => v))
  return [...new Set([...devices.map((d) => d.deviceUidHash), ...ofAgents])]
})

/**
 * Erase every account from this phone: the active one, all parked ones (keys
 * and card secrets), the list, connected sites and the wallet password.
 * clearKeys() alone removes only the active account.
 */
export const wipeAllAccounts = oneAtATime(async (): Promise<void> => {
  const list = await walletService.getWalletList()
  const active = await walletService.loadKeys()
  const pubs = new Set([...list.map((w) => w.stellarPublic), ...(active ? [active.stellarPublic] : [])])
  for (const pub of pubs) {
    await secureDeleteItem(parkedKeysKey(pub))
    await secureDeleteItem(parkedCardsKey(pub))
  }
  await walletService.clearKeys()
  // The list goes last: if this is interrupted, a retry still knows what to erase.
  await removeItem(StorageKeys.WALLET_LIST)
  await removeItem(StorageKeys.ACTIVE_WALLET_INDEX)
  await removeItem(REMOVED_KEY)
  await removeItem('dapp_connections')
  await clearPassword()
})

/**
 * Remove a parked account from this phone. The active one can't be removed.
 * It comes back with createAccount (same phrase) or by importing its phrase.
 */
export const removeAccount = oneAtATime(async (pub: string): Promise<void> => {
  const active = await walletService.loadKeys()
  if (active?.stellarPublic === pub) throw new Error('Switch to another account first, then remove this one.')
  const keys = await getItem<WalletKeys>(parkedKeysKey(pub))
  if (keys) {
    const { agentIndexNext, retiredAgentIndexes } = keys
    await setItem(REMOVED_KEY, { ...(await getItem<RemovedAccounts>(REMOVED_KEY)), [pub]: { agentIndexNext, retiredAgentIndexes } })
  }
  await secureDeleteItem(parkedKeysKey(pub))
  await secureDeleteItem(parkedCardsKey(pub))
  await walletService.removeWalletFromList(pub)
  await listActive()
})
