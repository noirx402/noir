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
import type { Device } from '@/types'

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
  const { devices, pendingTxHashes } = useAppStore.getState()
  // Write both parked copies before clearing anything, so a crash midway
  // leaves the account recoverable from its parked slot.
  await setItem(parkedKeysKey(pub), keys)
  await setItem(parkedCardsKey(pub), { store: entries, devices, pendingTxHashes } satisfies ParkedCards)
  for (const k of Object.keys(entries)) await secureDeleteItem(k)
}

/** Make `keys` the active account and bring back its cards, if it had any. */
async function activate(keys: WalletKeys): Promise<void> {
  const pub = keys.stellarPublic
  await walletService.saveKeys(keys)
  const parked = await getItem<ParkedCards>(parkedCardsKey(pub))
  if (parked) {
    for (const [k, v] of Object.entries(parked.store ?? {})) await secureSetItem(k, v)
  }
  const s = useAppStore.getState()
  s.setDevices(parked?.devices ?? [])
  useAppStore.setState({ pendingTxHashes: parked?.pendingTxHashes ?? [] })
  s.setTransactions([])
  s.setBalance({ xlm: 0 })
  s.setBalanceStale(true)
  if (s.user) s.setUser({ ...s.user, stellarPublicKey: pub })
  // The active account's parked copies are stale from now on; drop them.
  await removeItem(parkedKeysKey(pub))
  await removeItem(parkedCardsKey(pub))
  const list = await walletService.getWalletList()
  const idx = list.findIndex((w) => w.stellarPublic === pub)
  if (idx >= 0) await setItem(StorageKeys.ACTIVE_WALLET_INDEX, idx)
}

/** Lists the active account if it predates the account list (old installs). */
export async function ensureActiveListed(): Promise<void> {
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
    await renameAccount(keys.stellarPublic, name)
  }
  const idx = (await walletService.getWalletList()).findIndex((w) => w.stellarPublic === keys.stellarPublic)
  await setItem(StorageKeys.ACTIVE_WALLET_INDEX, Math.max(0, idx))
}

/** The account number the next "Create account" uses on the active phrase. */
export function nextAccountIndex(list: WalletListItem[], rootPublic: string, activeIndex = 0): number {
  const used = list.filter((w) => w.rootPublic === rootPublic || (w.stellarPublic === rootPublic)).map((w) => w.accountIndex ?? 0)
  return Math.max(activeIndex, ...used, 0) + 1
}

/**
 * Freighter-style "Create account": the next account on the active phrase.
 * Same recovery phrase backs it, so no new backup is needed.
 */
export async function createAccount(label?: string): Promise<WalletKeys> {
  const active = await walletService.loadKeys()
  if (!active?.mnemonic) throw new Error('Set up a wallet first')
  await ensureActiveListed()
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
}

/** Add (or switch to) a wallet from another recovery phrase, keeping the current one. */
export async function addImportedWallet(keys: WalletKeys): Promise<void> {
  const list = await walletService.getWalletList()
  const current = await walletService.loadKeys()
  if (current?.stellarPublic === keys.stellarPublic) {
    await ensureActiveListed()
    return
  }
  if (current) {
    await ensureActiveListed()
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
}

/** Switch the active account. Its keys must be on this phone. */
export async function switchAccount(pub: string): Promise<void> {
  const current = await walletService.loadKeys()
  if (current?.stellarPublic === pub) return
  const target = await getItem<WalletKeys>(parkedKeysKey(pub))
  if (!target) throw new Error("This account's keys aren't on this phone. Import its recovery phrase again.")
  await ensureActiveListed()
  await parkActive()
  await activate(target)
}

export async function renameAccount(pub: string, label: string): Promise<void> {
  const name = label.trim().slice(0, 32)
  if (!name) return
  const list = await walletService.getWalletList()
  await setItem(StorageKeys.WALLET_LIST, list.map((w) => (w.stellarPublic === pub ? { ...w, label: name } : w)))
  const active = await walletService.loadKeys()
  if (active?.stellarPublic === pub) await walletService.saveKeys({ ...active, label: name })
  else {
    const parked = await getItem<WalletKeys>(parkedKeysKey(pub))
    if (parked) await setItem(parkedKeysKey(pub), { ...parked, label: name })
  }
}

/**
 * Erase every account from this phone: the active one, all parked ones (keys
 * and card secrets), the list, connected sites and the wallet password.
 * clearKeys() alone removes only the active account.
 */
export async function wipeAllAccounts(): Promise<void> {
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
  await removeItem('dapp_connections')
  await clearPassword()
}

/** Remove a parked account from this phone. The active one can't be removed. */
export async function removeAccount(pub: string): Promise<void> {
  const active = await walletService.loadKeys()
  if (active?.stellarPublic === pub) throw new Error('Switch to another account first, then remove this one.')
  await secureDeleteItem(parkedKeysKey(pub))
  await secureDeleteItem(parkedCardsKey(pub))
  await walletService.removeWalletFromList(pub)
  await ensureActiveListed()
}
