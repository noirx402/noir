import type { TagModel } from '@/lib/nfcHardware'

export type UserRole = 'consumer' | 'merchant'

export type StellarNetwork = 'testnet' | 'mainnet'

export type ToastType = 'success' | 'error' | 'info' | 'warning'

export type TxFilter = 'all' | 'sent' | 'received' | 'pending' | 'confirmed' | 'failed'

/** 'XLM' or a token code such as 'USDC'. */
export type AssetCode = string

export interface SecuritySettings {
  backgroundLockTimeoutSec: number
  /** Offer the phone's own unlock (fingerprint, face, PIN/pattern) before the wallet password. */
  deviceUnlockEnabled: boolean
}

export interface User {
  id: string
  /** Not collected by the app; kept optional for backend API compatibility. */
  email?: string
  phoneNumber?: string
  stellarPublicKey: string
  /**
   * Retained for backend API compatibility only — the KYC/verification feature
   * is not surfaced in the app. Safe to ignore client-side.
   */
  kycLevel?: number
  role: UserRole
  displayName: string
  avatarUrl?: string
}

export interface Device {
  id: string
  userId: string
  deviceUidHash: string
  label: string
  agentPublicKey?: string
  /** Chip detected when the card was linked (lib/nfcHardware.ts); absent on cards linked before Sprint 2. */
  tagModel?: TagModel
  status: 'active' | 'frozen' | 'lost' | 'deactivated'
  dailySpendLimitCents: number
  accumulatedTodayCents: number
  lastTapAt: string | null
  createdAt: string
}

export interface Transaction {
  id: string
  stellarTxHash: string | null
  /**
   * Hash of a payment this phone signed but has no answer for yet, saved just
   * before sending. No screen shows it; txMonitor settles it after a restart.
   */
  sentHash?: string
  merchantId: string
  merchantName: string
  userId: string
  deviceId: string
  amountCents: number
  assetCode: AssetCode
  status: 'pending' | 'confirmed' | 'failed'
  errorMessage: string | null
  createdAt: string
  /** Set for on-chain history; older local/backend records omit it. */
  direction?: 'in' | 'out'
  /**
   * A swap (a path payment from this account to itself): what was spent.
   * `amountCents`/`assetCode` then hold what was received.
   */
  swapFrom?: { amountCents: number; assetCode: string }
}

export interface Balance {
  xlm: number
  /**
   * Subentries on the account (trustlines, offers, signers, data entries).
   * Each locks an extra base reserve, so spendable balance depends on it.
   * Optional because a freshly rehydrated store has not read the account yet.
   */
  subentryCount?: number
  /** Tokens held through trustlines (everything except XLM). */
  tokens?: TokenBalance[]
}

/** One trustline: a non-XLM token the account can hold. */
export interface TokenBalance {
  code: string
  issuer: string
  /** Decimal string, 7 places (Horizon's format). */
  balance: string
  limit: string
  buyingLiabilities?: string
  sellingLiabilities?: string
  /** False while the issuer hasn't authorized this holder (auth-required assets). */
  authorized?: boolean
}

export interface NFCTag {
  uid: string
  type: string
  isWritable: boolean
  maxCapacity: number
  /** Chip model from the NFC hardware layer (lib/nfcHardware.ts). */
  model: TagModel
  /**
   * The first URL in the tag's NDEF message, if any. An NTAG 424 DNA set up
   * for SUN writes a fresh tap proof into it on every tap.
   */
  ndefUrl?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  timestamp: number
  isTyping?: boolean
}

export interface SmartTip {
  id: string
  title: string
  description: string
  icon: string
  action?: { label: string; route: string }
  dismissible: boolean
}

export interface Notification {
  id: string
  title: string
  body: string
  type: 'transaction' | 'security' | 'system' | 'promo'
  read: boolean
  createdAt: string
  data?: Record<string, string>
}

export interface ToastMessage {
  id: string
  type: ToastType
  title: string
  message?: string
  duration?: number
}

export interface X402Agent {
  publicKey: string
  privateKeyEncrypted?: string
  balanceStroops: number
  spendingBudgetStroops: number
  totalSpentStroops: number
  isActive: boolean
  createdAt: string
}

export interface Registration {
  deviceUid: string
  stellarPublicKey: string
  agentPublicKey: string
  deviceLabel: string
  createdAt: string
}

