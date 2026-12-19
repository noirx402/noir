import type { TagModel } from '@/lib/nfcHardware'

export type UserRole = 'consumer' | 'merchant'

export type StellarNetwork = 'testnet' | 'mainnet'

export type ToastType = 'success' | 'error' | 'info' | 'warning'

export type TxFilter = 'all' | 'sent' | 'received' | 'pending' | 'confirmed' | 'failed'

export type AssetCode = 'XLM'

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
  status: 'active' | 'frozen' | 'lost' | 'deactivated'
  dailySpendLimitCents: number
  accumulatedTodayCents: number
  lastTapAt: string | null
  createdAt: string
}

export interface Transaction {
  id: string
  stellarTxHash: string | null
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
}

export interface Balance {
  xlm: number
  /**
   * Subentries on the account (trustlines, offers, signers, data entries).
   * Each locks an extra base reserve, so spendable balance depends on it.
   * Optional because a freshly rehydrated store has not read the account yet.
   */
  subentryCount?: number
}

export interface MerchantSettings {
  autoConvertToFiat: boolean
  autoConvertThresholdCents: number
  dailyBankSweep: boolean
  payoutPreference: 'crypto_xlm'
}

export interface NFCTag {
  uid: string
  type: string
  isWritable: boolean
  maxCapacity: number
  /** Chip model from the NFC hardware layer (lib/nfcHardware.ts). */
  model: TagModel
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

export interface QueuedPayment {
  id: string
  rawDeviceUid: string
  deviceUidHash?: string
  merchantPublicKey: string
  amountCents: number
  assetCode: AssetCode
  terminalId?: string
  nonce?: string
  createdAt: string
  retryCount: number
}
