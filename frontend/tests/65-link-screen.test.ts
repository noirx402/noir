// @vitest-environment jsdom
// The real link screen, from scan to result. Its parts are plain DOM elements; Stellar is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => {
  const Box = ({ children }: any) => children ?? null
  return {
    View: Box, Text: Box, ScrollView: Box, KeyboardAvoidingView: Box, TextInput: () => null, Linking: {},
    StyleSheet: { create: (x: any) => x, hairlineWidth: 1 }, Platform: { OS: 'android', select: (o: any) => o.android ?? o.default },
    Keyboard: { addListener: () => ({ remove() {} }) }, useWindowDimensions: () => ({ height: 800, width: 360 }),
  }
})
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }))
vi.mock('expo-router', () => ({ useRouter: () => ({}) }))
vi.mock('expo-clipboard', () => ({}))
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
vi.mock('@/hooks/useNfc', () => ({ useNfc: () => ({ isSupported: true, isEnabled: true, error: null, scanTag: async () => ({ uid: '04AABBCC' }), clearTag: () => {} }) }))
vi.mock('@/services/nfc', () => ({ nfcService: { cancelRead: async () => {} } }))
vi.mock('@/services/fxRates', () => ({ fxRateService: { getRates: async () => ({ xlmToUsd: 0.1 }) } }))
vi.mock('@/components/Button', async () => {
  const { createElement: h } = await import('react')
  return { Button: ({ label, onPress, disabled }: any) => h('button', { onClick: onPress, disabled }, label) }
})
vi.mock('@/components/popup/Popup', async () => {
  const { createElement: h } = await import('react')
  return { Sheet: ({ visible, footer }: any) => (visible ? h('div', null, footer) : null) }
})
vi.mock('@/components/ui/ErrorState', () => ({ ErrorState: ({ title }: any) => title, NetworkTag: () => null }))
vi.mock('@/components/flow/AgentIntro', () => ({ AgentIntro: () => null, agentIntroSeen: async () => true }))
vi.mock('@/components/ui/List', () => ({ Group: () => null, GroupControl: () => null, GroupRow: () => null, GroupValueRow: () => null, TextAction: () => null }))
vi.mock('@/components/ui/CardFace', () => ({ CardFace: () => null }))
vi.mock('@/components/ui/Segmented', () => ({ Segmented: () => null }))
vi.mock('@/components/TokenIcon', () => ({ TokenIcon: () => null }))
vi.mock('@/components/brand/PressableScale', () => ({ PressableScale: () => null }))
vi.mock('@/components/brand/NfcScanPulse', () => ({ NfcScanPulse: () => null }))
vi.mock('@/components/brand/VerifyingPulse', () => ({ VerifyingPulse: () => null }))
vi.mock('@/components/brand/BrandGlyph', () => ({ TapGlyph: () => null }))

import { act, createElement } from 'react'
// @ts-expect-error The app has no @types/react-dom.
import { createRoot } from 'react-dom/client'
import { Account, Keypair, StrKey, xdr } from '@stellar/stellar-sdk'
import { DeviceProvisioningScreen } from '@/screens/DeviceProvisioningScreen'
import { x402 } from '@/domain/x402'
import { stellarService } from '@/services/stellar-service'
import { walletService } from '@/services/wallet'
import { AppConfig } from '@/constants/config'
import { useAppStore } from '@/store/useAppStore'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const wallet = Keypair.random()
const agent = Keypair.random().publicKey()
const other = Keypair.random().publicKey()
let el: HTMLElement
let root: { render: (el: unknown) => void; unmount: () => void }
/** What Stellar answers to register_agent, and whom it lists afterwards. */
let refusal: string | null
let listed: string | null

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const press = async (label: string) => {
  await act(async () => { [...el.querySelectorAll('button')].find((b) => b.textContent === label)!.click() })
  await settle()
}

beforeEach(async () => {
  vi.restoreAllMocks()
  refusal = null; listed = null
  for (const k of ['deviceRegistryContract', 'agentRegistryContract', 'paymentEscrowContract'] as const) {
    vi.spyOn(AppConfig.stellar, k, 'get').mockReturnValue(StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey())))
  }
  vi.spyOn(walletService, 'loadKeys').mockResolvedValue({ stellarSecret: wallet.secret() } as any)
  vi.spyOn(x402, 'getDeviceOwnership').mockResolvedValue({ status: 'free' })
  vi.spyOn(x402, 'getAgentIndexForDevice').mockResolvedValue(null)
  vi.spyOn(x402, 'createAgent').mockResolvedValue({ publicKey: agent } as any)
  vi.spyOn(x402, 'getAgentPolicy').mockImplementation(async () => listed
    ? { agent: listed, asset: x402.xlmToken(), maxAmountStroops: 0n, expiresAt: 0n, dailyCapStroops: 0n, periodSecs: 0 } : null)
  vi.spyOn(stellarService, 'accountExists').mockResolvedValue(true)
  vi.spyOn(stellarService, 'getBalanceStrict').mockResolvedValue({ xlm: 50, tokens: [] } as any)
  vi.spyOn(stellarService, 'loadSourceAccount').mockResolvedValue(new Account(wallet.publicKey(), '1') as any)
  vi.spyOn(stellarService, 'readContract').mockImplementation(async ({ method }: any) => {
    if (method === 'is_auth') return xdr.ScVal.scvBool(false)
    throw new Error('HostError: Error(Contract, #2)')
  })
  vi.spyOn(stellarService, 'invokeContractAndWait').mockImplementation(async ({ method }: any) => {
    if (method === 'register_agent' && refusal) throw new Error(refusal)
    return 'hash'
  })
  useAppStore.setState({ devices: [], user: { id: 'u', stellarPublicKey: wallet.publicKey(), role: 'consumer' } as any })
  el = document.createElement('div')
  root = createRoot(el)
  await act(async () => root.render(createElement(DeviceProvisioningScreen)))
  await settle()
})
afterEach(async () => { await act(async () => root.unmount()) })

const link = async () => { await press('Scan card'); await press('Sign & link') }
const cards = () => useAppStore.getState().devices.map((d) => [d.status, d.agentPublicKey])

describe('linking a card', () => {
  it('lists it and says so', async () => {
    await link()
    expect(el.textContent).toContain('Card linked')
    expect(cards()).toEqual([['active', agent]])
  })

  it('says it failed when Stellar lists another agent, and still lists the card so it can be revoked', async () => {
    refusal = 'HostError: Error(Contract, #3)'; listed = other
    await link()
    expect(el.textContent).toContain('Couldn’t link the card')
    expect(cards()).toEqual([['active', agent]])
  })

  it('lists nothing after any other failure', async () => {
    refusal = 'Transaction error: txInsufficientBalance'
    await link()
    expect(el.textContent).toContain('Not enough XLM')
    expect(cards()).toEqual([])
  })
})
