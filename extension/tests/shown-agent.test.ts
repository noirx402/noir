// Saving limits and adding XLM for fees act on the agent the user was shown, or not at all.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

const wallet = Keypair.random()
const listener = vi.hoisted(() => ({ ui: null as any }))
vi.hoisted(() => {
  const event = () => ({ addListener: () => {} })
  const area = (data: Record<string, unknown>) => ({
    get: async (k: string | string[]) => Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, data[x]])),
    set: async (v: object) => { Object.assign(data, v) }, remove: async (k: string | string[]) => { [k].flat().forEach((x) => delete data[x]) }, setAccessLevel: async () => {},
  })
  const any: any = (own: object) => new Proxy(own, { get: (t: any, p) => (p in t ? t[p] : String(p).startsWith('on') ? event() : async () => undefined) })
  ;(globalThis as any).chrome = any({
    runtime: any({ id: 'ext', getURL: () => 'chrome-extension://ext/', onMessage: { addListener: (f: unknown) => { listener.ui = f } } }),
    storage: any({ local: area({}), session: area({}) }),
    alarms: any({}), action: any({}), windows: any({}), tabs: any({}), notifications: any({}), permissions: any({}),
  })
})

import '../src/background'
import { Noir } from '../src/shared/noir'
import { tokenOf } from '../src/shared/tokens'

const HASH = 'ab'.repeat(32)
const own = Keypair.random().publicKey()
/** An SDK card's agent, whose key isn't from this wallet's phrase. */
const outside = Keypair.random().publicKey()
const other = Keypair.random().publicKey()

let writes: string[]
/** What the network says when the service worker reads the card. */
function chain(policyAgent: string | null, registryAgent = own) {
  vi.spyOn(Noir.prototype, 'ownership').mockResolvedValue({ status: 'mine', owner: wallet.publicKey(), agent: registryAgent, active: true, createdAt: null } as any)
  vi.spyOn(Noir.prototype, 'policy').mockResolvedValue(policyAgent === null ? null
    : { agent: policyAgent, asset: tokenOf('USDC').contract, maxAmount: 1n, expiresAt: null, periodSecs: 0, periodCap: 0n })
}

beforeEach(async () => {
  vi.restoreAllMocks()
  writes = []
  await chrome.storage.session.set({ secret: wallet.secret(), seed: '00'.repeat(64) })
  const { NoirAgentClient } = await import('@noirx402/agent-sdk')
  vi.spyOn(NoirAgentClient.prototype, 'getEscrowBalance').mockResolvedValue(0n)
  vi.spyOn(NoirAgentClient.prototype, 'getEscrowToken').mockResolvedValue(null)
  vi.spyOn(Noir.prototype, 'invoke').mockImplementation(async (_k, _c, method, args) => {
    writes.push(method === 'register_agent' ? `register_agent ${(await import('@stellar/stellar-sdk')).scValToNative(args[2])}` : method)
    return 'hash'
  })
  vi.spyOn(Noir.prototype, 'pay').mockImplementation(async (_k, to) => { writes.push(`pay ${to}`); return 'hash' })
})

const ask = (msg: object) => new Promise<any>((done) => { listener.ui(msg, { id: 'ext', url: 'chrome-extension://ext/popup.html' }, done) })
const limits = (agent: string) => ask({ type: 'setPolicy', deviceHash: HASH, agent, unit: 'USDC', perPayment: 5, expiryDays: 0, daily: 10 })
const fees = (agent: string) => ask({ type: 'topUpAgent', deviceHash: HASH, agent, amount: 2 })

describe('the agent the user was shown', () => {
  it.each([['this wallet’s own agent', own], ['an SDK card’s outside agent', outside]])('gets the limits and the XLM: %s', async (_n, agent) => {
    chain(agent)
    expect((await limits(agent)).ok).toBe(true)
    expect((await fees(agent)).ok).toBe(true)
    expect(writes).toEqual(['revoke_agent', `register_agent ${agent}`, `pay ${agent}`])
  })

  it('gets the limits of a frozen card', async () => {
    chain(null)
    expect((await limits(own)).ok).toBe(true)
    expect(writes).toEqual([`register_agent ${own}`])
  })

  it.each([['from the policy', () => chain(other)], ['from the registry', () => chain(null, other)]])('must match the one read later %s', async (_n, reply) => {
    reply()
    const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
    const refused = { ok: false, error: `This card now uses agent ${short(other)}, not ${short(own)}. Nothing was changed. Open the card again.` }
    expect(await limits(own)).toEqual(refused)
    expect(await fees(own)).toEqual(refused)
    expect(writes).toEqual([])
  })
})
