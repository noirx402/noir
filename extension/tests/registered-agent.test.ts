// A link that finds limits already set counts as done only when they are for the card's own agent.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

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
const wallet = Keypair.random()
const agent = Keypair.random().publicKey()
const other = Keypair.random().publicKey()

function rig(listed: string) {
  const n = new Noir('TESTNET')
  const writes: string[] = []
  vi.spyOn(n.client, 'getDevice').mockResolvedValue({ owner: wallet.publicKey(), agent, active: true, createdAt: null })
  vi.spyOn(n.client, 'getPolicy').mockResolvedValue({ agent: listed, asset: tokenOf('USDC').contract, maxAmount: 1n, expiresAt: null, periodSecs: 0, periodCap: 0n })
  vi.spyOn(n, 'account').mockResolvedValue({ exists: true, xlm: 100, subentries: 0, tokens: [] })
  vi.spyOn(n, 'invoke').mockImplementation(async (_k, _c, method) => { writes.push(method); return 'hash' })
  return { writes, link: () => n.link({ wallet, seed: new Uint8Array(64), deviceHash: HASH }) }
}

beforeEach(() => { vi.restoreAllMocks() })

describe('linking a card that already has limits', () => {
  it('says it was already linked when they are for its agent', async () => {
    const r = rig(agent)
    expect(await r.link()).toEqual({ deviceHash: HASH, agent, alreadyLinked: true })
    expect(r.writes).toEqual([])
  })

  it('fails like the first attempt when they are for another agent, and changes nothing', async () => {
    const r = rig(other)
    await expect(r.link()).rejects.toThrow('agentRegistry.register_agent failed: AlreadyRegistered (#3)')
    expect(r.writes).toEqual([])
  })
})

describe('what the owner reads after a link that stopped halfway', () => {
  const linkCard = async (policyOf: () => Promise<any>) => {
    await chrome.storage.session.set({ secret: wallet.secret(), seed: '00'.repeat(64) })
    vi.spyOn(Noir.prototype, 'link').mockRejectedValue(new Error('refused'))
    vi.spyOn(Noir.prototype, 'ownership').mockResolvedValue({ status: 'mine', owner: wallet.publicKey(), agent, active: true, createdAt: null } as any)
    vi.spyOn(Noir.prototype, 'policy').mockImplementation(policyOf)
    const msg = { type: 'linkCard', deviceHash: HASH, label: 'Card', unit: 'USDC', perPayment: 5, expiryDays: 0, daily: 10 }
    const answer = await new Promise<any>((done) => { listener.ui(msg, { id: 'ext', url: 'chrome-extension://ext/popup.html' }, done) })
    expect((await chrome.storage.local.get('cardLabels')).cardLabels).toEqual({ [HASH]: 'Card' })
    return answer
  }

  it('is to unlink and link again when another agent is listed', async () => {
    expect(await linkCard(async () => ({ agent: other }))).toEqual({ ok: false, error: 'Card is registered, but Stellar still lists limits for another agent. Unlink the card, then link it again.' })
  })

  it.each([
    ['no limits are listed', async () => null],
    ['its own agent is listed', async () => ({ agent })],
    ['the limits can’t be read', async () => { throw new Error('offline') }],
  ])('is to set its limits when %s', async (_n, policyOf) => {
    expect(await linkCard(policyOf)).toEqual({ ok: false, error: 'Card is registered but its limits aren’t set yet, so it can’t pay. Open it in Cards and set its limits to finish. (refused)' })
  })
})
