import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Account, Asset, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { NoirAgentClient, TESTNET } from '../src/index.js'

const HASH = 'c'.repeat(64)
const kp = Keypair.random()
const tx = new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: '100', networkPassphrase: TESTNET.networkPassphrase })
  .addOperation(Operation.payment({ destination: kp.publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(300).build()
tx.sign(kp)
const XDR = tx.toXDR()

type Step = string | Error
/** Answers each call with the next step; the last one repeats. */
function script(steps: Step[], times: number[], seen?: string[]) {
  let i = 0
  return async (arg: { toXDR(): string }) => {
    times.push(Date.now())
    seen?.push(typeof arg === 'string' ? arg : arg.toXDR())
    const s = steps[Math.min(i++, steps.length - 1)]
    if (s instanceof Error) throw s
    return { status: s, hash: HASH }
  }
}

function setup(sends: Step[], reads: Step[]) {
  const noir = new NoirAgentClient()
  const sentAt: number[] = []
  const readAt: number[] = []
  const sentXdr: string[] = []
  Object.assign(noir.server, { sendTransaction: script(sends, sentAt, sentXdr), getTransaction: script(reads, readAt) })
  return { noir, sentAt, readAt, sentXdr }
}

/** Runs fake time until `p` settles; returns its outcome and how long it took. */
async function settle(p: Promise<string>) {
  const start = Date.now()
  let done: { hash?: string; error?: Error & { hash?: string } } | undefined
  p.then((hash) => { done = { hash } }, (error) => { done = { error } })
  for (let i = 0; i < 400 && !done; i++) await vi.advanceTimersByTimeAsync(250)
  if (!done) throw new Error('submit never settled')
  return { ...done, ms: Date.now() - start }
}

const offline = new Error('socket hang up')

describe('submit', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('retries failed status reads until the transaction is confirmed', async () => {
    const t = setup(['PENDING'], [offline, 'NOT_FOUND', offline, 'SUCCESS'])
    expect((await settle(t.noir.submit(XDR))).hash).toBe(HASH)
    expect(t.sentAt).toHaveLength(1)
    expect(t.readAt).toHaveLength(4)
  })

  it.each([['failed', offline], ['empty', 'NOT_FOUND']])('stops at the deadline with the same message and the hash (%s reads)', async (_n, read) => {
    const t = setup(['PENDING'], [read])
    const r = await settle(t.noir.submit(XDR))
    expect(r.error).toBeInstanceOf(Error)
    expect(r.error!.constructor).toBe(Error)
    expect(r.error!.message).toBe(`transaction not confirmed after 60s (${HASH})`)
    expect(r.error!.hash).toBe(HASH)
    expect(r.ms).toBeGreaterThanOrEqual(60_000)
    expect(r.ms).toBeLessThan(62_500)
    expect(t.sentAt).toHaveLength(1)
  })

  it('sends the same transaction again after TRY_AGAIN_LATER, until it is taken', async () => {
    const t = setup(['TRY_AGAIN_LATER', 'TRY_AGAIN_LATER', 'PENDING'], ['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'SUCCESS'])
    expect((await settle(t.noir.submit(XDR))).hash).toBe(HASH)
    expect(t.sentXdr).toEqual([XDR, XDR, XDR])
  })

  it('stops sending at the deadline while the network stays busy', async () => {
    const t = setup(['TRY_AGAIN_LATER'], ['NOT_FOUND'])
    const start = Date.now()
    const r = await settle(t.noir.submit(XDR))
    expect(r.error!.message).toBe(`transaction not confirmed after 60s (${HASH})`)
    expect(r.error!.hash).toBe(HASH)
    expect(r.ms).toBeLessThan(62_500)
    expect(t.sentAt.length).toBeGreaterThan(1)
    expect(t.sentAt.at(-1)! - start).toBeLessThanOrEqual(60_000)
  })

  it('starts no send in the last 20 seconds, so the last one has time to confirm', async () => {
    const t = setup(['TRY_AGAIN_LATER'], ['NOT_FOUND'])
    const start = Date.now()
    await settle(t.noir.submit(XDR))
    const last = t.sentAt.at(-1)! - start
    expect(last).toBeGreaterThan(35_000)
    expect(last).toBeLessThanOrEqual(40_000)
    expect(t.readAt.at(-1)! - start).toBeGreaterThanOrEqual(60_000)
  })

  it('keeps reading the status when a repeated send is refused', async () => {
    // The same transaction may have arrived another way, so a refusal here isn't final.
    const paid = setup(['TRY_AGAIN_LATER', 'ERROR'], ['NOT_FOUND', 'NOT_FOUND', 'SUCCESS'])
    expect((await settle(paid.noir.submit(XDR))).hash).toBe(HASH)
    expect(paid.sentAt).toHaveLength(2)
    const unknown = await settle(setup(['TRY_AGAIN_LATER', 'ERROR'], ['NOT_FOUND']).noir.submit(XDR))
    expect(unknown.error!.message).toBe(`transaction not confirmed after 60s (${HASH})`)
    expect(unknown.error!.hash).toBe(HASH)
  })

  it('sends again when a repeated send got no answer', async () => {
    const t = setup(['TRY_AGAIN_LATER', offline, 'ERROR'], ['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'SUCCESS'])
    expect((await settle(t.noir.submit(XDR))).hash).toBe(HASH)
    expect(t.sentAt).toHaveLength(3)
  })

  it('adds the hash to the error of a first send without an answer', async () => {
    const lost = new Error('socket hang up')
    const r = await settle(setup([lost], ['NOT_FOUND']).noir.submit(XDR))
    expect(r.error).toBe(lost)
    expect(r.error!.message).toBe('socket hang up')
    expect(r.error!.hash).toBe(tx.hash().toString('hex'))
  })

  it.each([
    ['a frozen error', Object.freeze(new Error('socket hang up'))],
    ['an error with a read-only hash', Object.defineProperty(new Error('socket hang up'), 'hash', { value: 'own' })],
    ['a string', 'socket hang up'],
    ['nothing', undefined],
  ])('passes on %s from the first send as it is', async (_n, thrown) => {
    const { noir } = setup([], [])
    Object.assign(noir.server, { sendTransaction: () => Promise.reject(thrown) })
    expect((await settle(noir.submit(XDR))).error).toBe(thrown)
  })

  it.each(['PENDING', 'DUPLICATE'])('sends once when the answer is %s', async (status) => {
    const t = setup([status], ['NOT_FOUND', 'SUCCESS'])
    expect((await settle(t.noir.submit(XDR))).hash).toBe(HASH)
    expect(t.sentAt).toHaveLength(1)
  })

  it('leaves a refused or failed transaction as it was', async () => {
    expect((await settle(setup(['ERROR'], ['NOT_FOUND']).noir.submit(XDR))).error!.message).toBe('transaction rejected by the network: unknown')
    expect((await settle(setup(['PENDING'], ['FAILED']).noir.submit(XDR))).error!.message).toBe(`transaction failed on-chain (${HASH})`)
  })
})
