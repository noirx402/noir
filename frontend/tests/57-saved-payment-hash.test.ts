// A payment's hash is on disk before it is sent, so a restart can find out what became of it.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ disk: new Map<string, string>(), notify: vi.fn(), keys: { stellarSecret: '', stellarPublic: '' } }))
vi.mock('@/services/secureStorage', () => ({
  secureGetItem: async (k: string) => h.disk.get(k) ?? null,
  secureSetItem: async (k: string, v: string) => { h.disk.set(k, v) },
  secureDeleteItem: async (k: string) => { h.disk.delete(k) },
  isSecretKey: () => false,
}))
vi.mock('@/services/wallet', () => ({ walletService: { loadKeys: async () => h.keys } }))
vi.mock('expo-notifications', () => ({ scheduleNotificationAsync: h.notify }))

import * as sdk from '@stellar/stellar-sdk/axios'
import { stellarService } from '@/services/stellar-service'
import { x402, tokenContractOf } from '@/domain/x402'
import { AppConfig } from '@/constants/config'
import { useAppStore } from '@/store/useAppStore'
import { sendXlm } from '@/lib/sendPayment'
import { startLocalTx, noteSent, settleLocalTx, mergeHistory } from '@/lib/localTx'
import { unlistedTransactions } from '@/lib/txFormat'
import { GIVE_UP_AFTER_MS, settleLeftovers } from '@/services/txMonitor'
import type { Transaction } from '@/types'

const { Keypair, xdr } = sdk
const wallet = Keypair.random()
const agent = Keypair.random()
const to = Keypair.random().publicKey()
const contract = () => sdk.StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()))
const CARD = 'ab'.repeat(32)
const ESCROW = contract()
const XLM = tokenContractOf('native')
Object.assign(h.keys, { stellarSecret: wallet.secret(), stellarPublic: wallet.publicKey() })
const svc = stellarService as any
const hashOf = (tx: any) => Buffer.from(tx.hash()).toString('hex')
const txs = () => useAppStore.getState().transactions
const send = (destination = to) => sendXlm({ destination, amountXlm: 5, label: 'Sent' })

/** What was saved on disk at the moment each transaction went out. */
let atSend: { hash: string; saved: Transaction | undefined; queue: string[] }[]
let submit: (tx: any) => Promise<unknown>

beforeEach(() => {
  vi.restoreAllMocks()
  h.notify.mockClear()
  h.disk.clear()
  h.disk.set('x402.agent.2.secret', agent.secret())
  useAppStore.setState({ transactions: [], pendingTxHashes: [] })
  atSend = []
  submit = async (tx) => ({ hash: hashOf(tx), status: 'PENDING' })
  const go = async (tx: any) => {
    const state = JSON.parse(h.disk.get('noir-wallet') ?? '{}').state
    atSend.push({ hash: hashOf(tx), saved: state?.transactions[0], queue: state?.pendingTxHashes })
    return submit(tx)
  }
  svc.horizon = {
    loadAccount: async (id: string) => new sdk.Account(id, '10'),
    fetchTimebounds: async () => ({ minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 30 }),
    submitTransaction: go,
  }
  svc.soroban = {
    simulateTransaction: async (tx: any) => ({
      _parsed: true, id: '1', latestLedger: 5000, events: [], minResourceFee: '1000', transactionData: new sdk.SorobanDataBuilder().setResourceFee(1000),
      result: {
        auth: [new xdr.SorobanAuthorizationEntry({
          credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
          rootInvocation: new xdr.SorobanAuthorizedInvocation({
            function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(tx.operations[0].func.invokeContract()), subInvocations: [],
          }),
        })],
        retval: xdr.ScVal.scvVoid(),
      },
    }),
    sendTransaction: go,
    getTransaction: async () => ({ status: 'SUCCESS' }),
  }
  vi.spyOn(AppConfig.stellar, 'paymentEscrowContract', 'get').mockReturnValue(ESCROW)
  vi.spyOn(stellarService, 'ensureAccountFunded').mockResolvedValue(true)
  vi.spyOn(stellarService, 'accountExists').mockResolvedValue(true)
  vi.spyOn(stellarService, 'getBalanceStrict').mockResolvedValue({ xlm: 500, subentryCount: 1, tokens: [] })
})

describe('before a payment is sent', () => {
  const start = () => startLocalTx({ merchantName: 'Card', amountCents: 100, direction: 'out' })
  /** One payment went out, with its hash saved where no screen or monitor looks for it. */
  const savedFirst = () => {
    expect(atSend).toHaveLength(1)
    expect(atSend[0].saved).toMatchObject({ status: 'pending', stellarTxHash: null, sentHash: atSend[0].hash })
    expect(atSend[0].queue).toEqual([])
  }
  it('its hash is saved: sending to an account and to a contract', async () => {
    await send()
    savedFirst()
    atSend = []; useAppStore.setState({ transactions: [] })
    await send(contract())
    savedFirst()
  })
  it('its hash is saved: card top-ups, to a new and an existing account, and the tap balance', async () => {
    const topUp = () => x402.topUpAgent(3, wallet.secret(), 2, noteSent(start()))
    await topUp()
    savedFirst()
    atSend = []; useAppStore.setState({ transactions: [] })
    vi.spyOn(stellarService, 'accountExists').mockResolvedValue(false)
    await topUp()
    savedFirst()
    atSend = []; useAppStore.setState({ transactions: [] })
    vi.spyOn(x402, 'getDeviceOwnership').mockResolvedValue({ status: 'mine', owner: wallet.publicKey(), agent: agent.publicKey(), createdAt: null, active: true } as any)
    await x402.fundEscrow({ walletSecret: wallet.secret(), deviceHashHex: CARD, amountXlm: 2, token: XLM, beforeSend: noteSent(start()) })
    savedFirst()
  })
  it('the hash is dropped once Stellar answers, refuses or stays silent', async () => {
    await send()
    expect(txs()[0]).toMatchObject({ status: 'confirmed', stellarTxHash: atSend[0].hash })
    expect(txs()[0].sentHash).toBeUndefined()
    submit = async () => { throw Object.assign(new Error('bad'), { response: { status: 400, data: {} } }) }
    await send().catch(() => {})
    expect(txs()[0]).toMatchObject({ status: 'failed', stellarTxHash: null })
    expect(txs()[0].sentHash).toBeUndefined()
    submit = async () => { throw new Error('Network Error') }
    await send().catch(() => {})
    expect(txs()[0]).toMatchObject({ status: 'pending', stellarTxHash: atSend[2].hash })
    expect(txs()[0].sentHash).toBeUndefined()
  })
})

describe('after a restart', () => {
  const NOW = Date.parse('2026-12-01T10:00:00Z')
  const HASH = 'cd'.repeat(32)
  let id = ''
  /** An entry as the closed app left it, `age` ms before now, read back from disk. */
  const left = (age: number, note = true) => {
    id = startLocalTx({ merchantName: 'Sent · GABC', merchantId: to, amountCents: 500, direction: 'out' })
    if (note) noteSent(id)(HASH)
    const saved = JSON.parse(JSON.stringify(unlistedTransactions(txs()))) as Transaction[]
    useAppStore.setState({ transactions: saved.map((t) => ({ ...t, createdAt: new Date(NOW - age).toISOString() })) })
  }
  const answers = (rpc: string, horizon: string | Error) => {
    vi.spyOn(stellarService, 'getTransactionStatus').mockResolvedValue({ status: rpc } as any)
    return vi.spyOn(stellarService, 'getPaymentStatus').mockImplementation(async () => { if (horizon instanceof Error) throw horizon; return horizon as any })
  }
  const settle = () => settleLeftovers(NOW, NOW - 1000)
  const quiet = () => {
    expect(h.notify).not.toHaveBeenCalled()
    expect(useAppStore.getState().pendingTxHashes).toEqual([])
    expect(txs()).toHaveLength(1)
  }

  it.each([['SUCCESS', 'not_found', 'confirmed'], ['NOT_FOUND', 'confirmed', 'confirmed'], ['FAILED', 'not_found', 'failed'], ['NOT_FOUND', 'failed', 'failed']])(
    'an entry is settled from what Stellar says (%s, %s)', async (rpc, horizon, status) => {
      left(60_000); answers(rpc, horizon)
      await settle()
      expect(txs()[0]).toMatchObject({ id, status, stellarTxHash: HASH })
      expect(txs()[0].sentHash).toBeUndefined()
      quiet()
    })
  it('a settled entry and its row on Stellar are one', async () => {
    left(60_000); answers('SUCCESS', 'confirmed')
    await settle()
    expect(mergeHistory([{ ...txs()[0], id: 'op-1' }], txs())).toHaveLength(1)
  })
  it('one Stellar doesn’t know waits until it can no longer arrive', async () => {
    left(60_000); answers('NOT_FOUND', 'not_found')
    await settle()
    expect(txs()[0]).toMatchObject({ status: 'pending', sentHash: HASH })
    await settleLeftovers(NOW + GIVE_UP_AFTER_MS, NOW - 1000)
    expect(txs()[0]).toMatchObject({ status: 'failed', stellarTxHash: null, errorMessage: expect.stringContaining('nothing was sent') })
    quiet()
  })
  it('stays as it is when Stellar can’t be asked', async () => {
    left(GIVE_UP_AFTER_MS * 2); answers('NOT_FOUND', new Error('Network Error'))
    await settle()
    expect(txs()[0]).toMatchObject({ status: 'pending', sentHash: HASH })
  })
  it('leaves entries without a saved hash, and payments being sent now, alone', async () => {
    left(60_000, false)
    const asked = answers('SUCCESS', 'confirmed')
    await settle()
    expect(txs()[0]).toMatchObject({ status: 'pending', stellarTxHash: null })
    useAppStore.setState({ transactions: [] })
    left(0)
    await settle()
    expect(txs()[0]).toMatchObject({ status: 'pending', sentHash: HASH })
    expect(asked).not.toHaveBeenCalled()
  })
  it('an entry settled meanwhile keeps its result', async () => {
    left(60_000)
    vi.spyOn(stellarService, 'getTransactionStatus').mockImplementation(async () => {
      settleLocalTx(id, { status: 'failed', errorMessage: 'x' })
      return { status: 'SUCCESS' } as any
    })
    await settle()
    expect(txs()[0]).toMatchObject({ status: 'failed', errorMessage: 'x' })
  })
})
