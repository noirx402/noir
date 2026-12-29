import { describe, it, expect } from 'vitest'
import { Address, Contract, Keypair, nativeToScVal, scValToNative, xdr, type rpc } from '@stellar/stellar-sdk'
import {
  TESTNET, cursorLedger, decodeEvent, eventToJSON, refusalReason, normalizeDeviceHash, parseContractError,
  signWebhookBody, verifyWebhookSignature, startWebhookRelay, SIGNATURE_HEADER, keypairSigner,
  toCall, toHex, fromHex, toStroops, fromStroops, walletSigner, noirExtension, noirExtensionSigner,
  parseDeviceInfo, NoirAgentClient, parsePolicy, parseTagProfile, tagProfileScVal,
  createPaymentRequest, signPaymentRequest, verifyPaymentRequest, decidePaymentRequest, nextAuthorizeNonce, REQUEST_TTL_SEC,
  verifySun, parseSunUrl, diversifyKey, deriveCardKeys, makeSunMessage,
  type NoirAgentPolicy, type NoirEvent,
} from '../src/index.js'

const C = TESTNET.contracts
const HASH = 'ab'.repeat(32)
const agent = Keypair.random().publicKey()
const merchant = Keypair.random().publicKey()
const asset = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'

const sym = (s: string) => xdr.ScVal.scvSymbol(s)
const bytes = (h: string) => xdr.ScVal.scvBytes(Buffer.from(h, 'hex'))
const addr = (a: string) => new Address(a).toScVal()
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })

function raw(contractId: string, topic: xdr.ScVal[], value: xdr.ScVal, ok = true): rpc.Api.EventResponse {
  return {
    id: '0001-1', type: 'contract', ledger: 100, ledgerClosedAt: '2026-10-09T00:00:00Z',
    transactionIndex: 0, operationIndex: 0, inSuccessfulContractCall: ok, txHash: 'f'.repeat(64),
    contractId: new Contract(contractId), topic, value,
  } as rpc.Api.EventResponse
}

describe('decodeEvent', () => {
  it('decodes every Noir event the contracts publish', () => {
    const cases: [string, xdr.ScVal[], xdr.ScVal, Partial<NoirEvent>][] = [
      [C.deviceRegistry, [sym('register'), bytes(HASH)], addr(agent), { type: 'device.registered', deviceHash: HASH, agent }],
      [C.deviceRegistry, [sym('revoke'), bytes(HASH)], xdr.ScVal.scvMap([]), { type: 'device.revoked', deviceHash: HASH }],
      [C.deviceRegistry, [sym('profile'), bytes(HASH)], tagProfileScVal({ model: 'NTAG424_DNA', sun: true }), { type: 'device.profile', deviceHash: HASH, profile: { model: 'NTAG424_DNA', sun: true } }],
      [C.agentRegistry, [sym('agent_reg'), bytes(HASH)], addr(agent), { type: 'agent.registered', deviceHash: HASH, agent }],
      [C.agentRegistry, [sym('agent_rev'), bytes(HASH)], xdr.ScVal.scvMap([]), { type: 'agent.revoked', deviceHash: HASH }],
      [C.paymentEscrow, [sym('fund'), bytes(HASH)], i128(50n), { type: 'escrow.funded', deviceHash: HASH, amount: 50n }],
      [C.paymentEscrow, [sym('defund'), bytes(HASH)], i128(7n), { type: 'escrow.defunded', deviceHash: HASH, amount: 7n }],
      [C.paymentEscrow, [sym('sweep'), bytes(HASH)], i128(9n), { type: 'escrow.swept', deviceHash: HASH, amount: 9n }],
      [C.paymentEscrow, [sym('authorize'), bytes(HASH), addr(merchant)], i128(3n), { type: 'payment.authorized', deviceHash: HASH, merchant, amount: 3n }],
      [C.paymentEscrow, [sym('claim'), addr(merchant)], i128(3n), { type: 'payment.claimed', merchant, amount: 3n }],
      [C.paymentEscrow, [sym('pay'), bytes(HASH), addr(merchant)], i128(4n), { type: 'payment.paid', deviceHash: HASH, recipient: merchant, amount: 4n }],
    ]
    for (const [cid, topic, value, want] of cases) {
      expect(decodeEvent(raw(cid, topic, value), C)).toMatchObject({ ...want, contractId: cid, ledger: 100 })
    }
  })

  it('decodes the escrow event maps (token and owner) of the current contract', () => {
    const tok = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
    const m = (o: Record<string, unknown>) => nativeToScVal(o, { type: { amount: ['symbol', 'i128'], total: ['symbol', 'i128'], balance: ['symbol', 'i128'], token: ['symbol', 'address'], owner: ['symbol', 'address'] } })
    expect(decodeEvent(raw(C.paymentEscrow, [sym('pay'), bytes(HASH), addr(merchant)], m({ amount: 4n, token: tok })), C))
      .toMatchObject({ type: 'payment.paid', amount: 4n, token: tok, recipient: merchant })
    expect(decodeEvent(raw(C.paymentEscrow, [sym('claim'), addr(merchant)], m({ total: 6n, token: tok })), C))
      .toMatchObject({ type: 'payment.claimed', amount: 6n, token: tok })
    expect(decodeEvent(raw(C.paymentEscrow, [sym('sweep'), bytes(HASH)], m({ balance: 9n, owner: agent, token: tok })), C))
      .toMatchObject({ type: 'escrow.swept', amount: 9n, owner: agent, token: tok })
  })

  it('ignores other contracts, unknown topics, failed calls and malformed payloads', () => {
    const other = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
    expect(decodeEvent(raw(other, [sym('fund'), bytes(HASH)], i128(1n)), C)).toBeNull()
    expect(decodeEvent(raw(C.paymentEscrow, [sym('mystery'), bytes(HASH)], i128(1n)), C)).toBeNull()
    expect(decodeEvent(raw(C.paymentEscrow, [sym('fund'), bytes(HASH)], i128(1n), false), C)).toBeNull()
    expect(decodeEvent(raw(C.paymentEscrow, [sym('fund'), bytes(HASH)], xdr.ScVal.scvSymbol('x')), C)).toBeNull()
  })

  it('serialises amounts as strings for JSON', () => {
    const e = decodeEvent(raw(C.paymentEscrow, [sym('fund'), bytes(HASH)], i128(12345678901234567890n)), C)!
    expect(JSON.parse(JSON.stringify(eventToJSON(e))).amount).toBe('12345678901234567890')
  })
})

describe('refusalReason mirrors check_payment', () => {
  const policy: NoirAgentPolicy = { agent, asset, maxAmount: 100n, expiresAt: new Date('2030-01-01'), periodSecs: 0, periodCap: 0n }
  const ok = { agent, asset, amount: 10n }
  const now = new Date('2026-10-09')
  it('names each rule', () => {
    expect(refusalReason(null, ok, now)).toBe('no_agent')
    expect(refusalReason(policy, { ...ok, agent: merchant }, now)).toBe('wrong_agent')
    expect(refusalReason(policy, { ...ok, asset: C.paymentEscrow }, now)).toBe('wrong_asset')
    expect(refusalReason(policy, { ...ok, amount: 0n }, now)).toBe('invalid_amount')
    expect(refusalReason(policy, { ...ok, amount: 101n }, now)).toBe('over_limit')
    expect(refusalReason(policy, ok, new Date('2031-01-01'))).toBe('expired')
  })
  it('treats maxAmount 0 as no cap', () => {
    expect(refusalReason({ ...policy, maxAmount: 0n }, { ...ok, amount: 10n ** 18n }, new Date('2031-01-01'))).toBe('expired')
  })
})

describe('helpers', () => {
  it('normalizes device hashes and rejects anything that is not 32 bytes', () => {
    expect(normalizeDeviceHash('0x' + 'AB'.repeat(32))).toBe(HASH)
    expect(() => normalizeDeviceHash('abc')).toThrow()
  })
  it('reads the ledger out of an RPC event cursor', () => {
    expect(cursorLedger('0021902353229717504-0000000000')).toBe(5099539)
    expect(cursorLedger('')).toBe(0)
  })
  it('names contract errors', () => {
    const e = parseContractError('paymentEscrow', 'authorize', 'HostError: Error(Contract, #3)')
    expect(e?.errorName).toBe('AgentNotAuthorized')
    expect(parseContractError('paymentEscrow', 'defund_escrow', 'Error(Contract, #9)')?.errorName).toBe('InvalidAsset')
    expect(parseContractError('agentRegistry', 'revoke_agent', 'Error(Contract, #5)')?.errorName).toBe('NotOwner')
    expect(parseContractError('paymentEscrow', 'claim', 'network down')).toBeNull()
  })
  it('keypairSigner signs without exposing the secret', async () => {
    const kp = Keypair.random()
    const s = keypairSigner(kp.secret())
    expect(s.publicKey).toBe(kp.publicKey())
    expect(Object.values(s)).not.toContain(kp.secret())
  })
})

describe('webhooks', () => {
  const secret = 'test-secret-0123456789abcdef'
  const body = JSON.stringify({ event: { id: '1' } })

  it('verifies a genuine signature and rejects tampering, wrong secret and stale deliveries', async () => {
    const header = await signWebhookBody(secret, body, 1_000_000)
    expect(await verifyWebhookSignature(secret, body, header, { nowSec: 1_000_010 })).toBe(true)
    expect(await verifyWebhookSignature(secret, body + ' ', header, { nowSec: 1_000_010 })).toBe(false)
    expect(await verifyWebhookSignature('other', body, header, { nowSec: 1_000_010 })).toBe(false)
    expect(await verifyWebhookSignature(secret, body, header, { nowSec: 1_000_000 + 301 })).toBe(false)
    expect(await verifyWebhookSignature(secret, body, null)).toBe(false)
  })

  it('relay POSTs each event signed, retries server errors, and stops on 4xx', async () => {
    let onEvent!: (e: NoirEvent) => Promise<void>
    const fakeClient = { watch: (o: { onEvent: typeof onEvent }) => { onEvent = o.onEvent; return () => {} } } as unknown as NoirAgentClient
    const statuses = [500, 200, 400]
    const calls: { headers: Record<string, string>; body: string }[] = []
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls.push({ headers: init.headers as Record<string, string>, body: init.body as string })
      const status = statuses.shift()!
      return { ok: status < 300, status } as Response
    }) as typeof fetch
    const results: { ok: boolean; attempts: number }[] = []
    startWebhookRelay(fakeClient, { url: 'https://example.test/hook', secret, fetchImpl, backoffMs: 0, onDelivery: (_e, r) => results.push(r) })

    const event = decodeEvent(raw(C.paymentEscrow, [sym('fund'), bytes(HASH)], i128(5n)), C)!
    await onEvent(event)
    expect(results[0]).toEqual({ ok: true, status: 200, attempts: 2 })
    expect(await verifyWebhookSignature(secret, calls[1].body, calls[1].headers[SIGNATURE_HEADER])).toBe(true)

    await onEvent(event)
    expect(results[1]).toMatchObject({ ok: false, status: 400, attempts: 1 })
    expect(calls).toHaveLength(3) // no retry after the 400
  })
})

describe('toCall', () => {
  const owner = Keypair.random().publicKey()
  const native = (v: xdr.ScVal) => scValToNative(v)

  it('puts the acting account where each contract expects it', () => {
    const auth = toCall(agent, { kind: 'authorize', deviceHash: HASH, merchant, asset, amount: 5n, nonce: 7n })
    expect(auth.contract).toBe('paymentEscrow')
    expect(auth.method).toBe('authorize')
    const [who, device, ...rest] = auth.args.map(native)
    expect(who).toBe(agent)
    expect(toHex(device as Uint8Array)).toBe(HASH)
    expect(rest).toEqual([merchant, asset, 5n, 7n])

    const pay = toCall(agent, { kind: 'pay', deviceHash: HASH, recipient: merchant, asset, amount: 5n, nonce: 8n })
    expect([pay.contract, pay.method]).toEqual(['paymentEscrow', 'pay'])
    expect(pay.args.map(native).slice(2)).toEqual([merchant, asset, 5n, 8n])
    expect(pay.args.map(native)[0]).toBe(agent)

    const claim = toCall(merchant, { kind: 'claim', token: asset })
    expect(claim.args.map(native)).toEqual([asset, merchant])

    const fund = toCall(owner, { kind: 'fundEscrow', deviceHash: HASH, token: asset, amount: 9n })
    expect(fund.method).toBe('fund_escrow')
    expect(fund.args.map(native)[1]).toBe(owner)
  })

  it('encodes a policy expiry as unix seconds, or 0 for none', () => {
    const at = new Date('2030-01-01T00:00:00Z')
    const reg = toCall(owner, { kind: 'registerAgent', deviceHash: HASH, agent, asset, maxAmount: 10n, expiresAt: at })
    expect(reg.contract).toBe('agentRegistry')
    expect(native(reg.args[5])).toBe(BigInt(at.getTime() / 1000))
    const forever = toCall(owner, { kind: 'registerAgent', deviceHash: HASH, agent, asset, maxAmount: 0n })
    expect(native(forever.args[5])).toBe(0n)
    // No period cap unless asked for: both period args are 0.
    expect([native(forever.args[6]), native(forever.args[7])]).toEqual([0n, 0n])
  })

  it('encodes a daily period cap after the expiry', () => {
    const reg = toCall(owner, { kind: 'registerAgent', deviceHash: HASH, agent, asset, maxAmount: 10n, periodSecs: 86_400, periodCap: 500n })
    expect(reg.args).toHaveLength(8)
    expect([native(reg.args[6]), native(reg.args[7])]).toEqual([86_400n, 500n])
  })

  it('covers the device lifecycle: register, sweep, revoke', () => {
    const reg = toCall(owner, { kind: 'registerDevice', deviceHash: HASH, agent })
    expect([reg.contract, reg.method]).toEqual(['deviceRegistry', 'register'])
    const [who, device, regAgent] = reg.args.map(native)
    expect([who, toHex(device as Uint8Array), regAgent]).toEqual([owner, HASH, agent])

    const sweep = toCall(owner, { kind: 'sweepOnRevoke', deviceHash: HASH, token: asset })
    expect([sweep.contract, sweep.method]).toEqual(['paymentEscrow', 'sweep_on_revoke'])
    expect(sweep.args).toHaveLength(2)
    const [token, sweepDevice] = sweep.args.map(native)
    expect([token, toHex(sweepDevice as Uint8Array)]).toEqual([asset, HASH])

    const revoke = toCall(owner, { kind: 'revokeDevice', deviceHash: HASH })
    expect([revoke.contract, revoke.method]).toEqual(['deviceRegistry', 'revoke'])
    expect(revoke.args.map(native)[0]).toBe(owner)
  })

  it('registers a device with its tag profile (Sprint 2)', () => {
    const reg = toCall(owner, { kind: 'registerDeviceWithProfile', deviceHash: HASH, agent, profile: { model: 'NTAG215', sun: false } })
    expect([reg.contract, reg.method]).toEqual(['deviceRegistry', 'register_with_profile'])
    const [who, device, regAgent, profile] = reg.args.map(native)
    expect([who, toHex(device as Uint8Array), regAgent]).toEqual([owner, HASH, agent])
    expect(profile).toEqual({ model: 2, sun: false })

    const set = toCall(owner, { kind: 'setTagProfile', deviceHash: HASH, profile: { model: 'NTAG424_DNA', sun: true } })
    expect([set.contract, set.method]).toEqual(['deviceRegistry', 'set_profile'])
    expect(set.args.map(native)[2]).toEqual({ model: 4, sun: true })
  })

  it('maps every tag model both ways and refuses SUN on a static-UID tag', () => {
    for (const model of ['unknown', 'NTAG213', 'NTAG215', 'NTAG216', 'NTAG424_DNA'] as const) {
      expect(parseTagProfile(tagProfileScVal({ model, sun: false }))).toEqual({ model, sun: false })
    }
    expect(parseTagProfile(tagProfileScVal({ model: 'NTAG424_DNA', sun: true }))).toEqual({ model: 'NTAG424_DNA', sun: true })
    expect(() => tagProfileScVal({ model: 'NTAG213', sun: true })).toThrow(/NTAG 424/)
    expect(() => tagProfileScVal({ model: 'Mifare' as never, sun: false })).toThrow(/Unknown tag model/)
  })
})

describe('hex helpers', () => {
  it('round-trips bytes without Buffer', () => {
    const bytes = Uint8Array.from([0, 1, 15, 16, 255])
    expect(toHex(bytes)).toBe('00010f10ff')
    expect(fromHex('00010f10ff')).toEqual(bytes)
  })
})

describe('amounts', () => {
  it('converts exactly both ways', () => {
    expect(toStroops('1.5')).toBe(15_000_000n)
    expect(toStroops('0.0000001')).toBe(1n)
    expect(toStroops(12)).toBe(120_000_000n)
    expect(toStroops('100')).toBe(1_000_000_000n)
    expect(fromStroops(15_000_000n)).toBe('1.5')
    expect(fromStroops(1n)).toBe('0.0000001')
    expect(fromStroops(-25_000_000n)).toBe('-2.5')
    expect(fromStroops(toStroops('922337203685.4775807'))).toBe('922337203685.4775807')
  })
  it('rejects junk and too many decimals', () => {
    expect(() => toStroops('1.00000001')).toThrow(/7 decimals/)
    expect(() => toStroops('abc')).toThrow()
  })
})

describe('walletSigner', () => {
  it('adapts SEP-43 wallets (object or string results) and surfaces their errors', async () => {
    const seen: unknown[] = []
    const kit = { signTransaction: async (xdr: string, o?: object) => { seen.push([xdr, o]); return { signedTxXdr: 'SIGNED' } } }
    const s = walletSigner(kit, agent)
    expect(s.publicKey).toBe(agent)
    expect(await s.signTransaction('X', { networkPassphrase: 'P' })).toBe('SIGNED')
    expect(seen[0]).toEqual(['X', { networkPassphrase: 'P', address: agent }])
    expect(await walletSigner({ signTransaction: async () => 'RAW' }, agent).signTransaction('X', { networkPassphrase: 'P' })).toBe('RAW')
    const rejecting = walletSigner({ signTransaction: async () => ({ signedTxXdr: '', error: { code: -4, message: 'rejected' } }) }, agent)
    await expect(rejecting.signTransaction('X', { networkPassphrase: 'P' })).rejects.toMatchObject({ message: 'rejected', code: -4 })
  })
  it('finds the Noir extension only when installed', async () => {
    expect(noirExtension()).toBeNull()
    await expect(noirExtensionSigner()).rejects.toThrow(/not installed/)
    const g = globalThis as { window?: unknown }
    g.window = { noir: { stellar: { isNoir: true, requestAccess: async () => ({ address: agent }), signTransaction: async () => ({ signedTxXdr: 'S' }) } } }
    try {
      const signer = await noirExtensionSigner()
      expect(signer.publicKey).toBe(agent)
    } finally { delete g.window }
  })
})

describe('device registry reads', () => {
  const owner = Keypair.random().publicKey()
  const deviceInfo = (status: number, createdAt: bigint) => xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: sym('agent'), val: addr(agent) }),
    new xdr.ScMapEntry({ key: sym('created_at'), val: nativeToScVal(createdAt, { type: 'u64' }) }),
    new xdr.ScMapEntry({ key: sym('owner'), val: addr(owner) }),
    new xdr.ScMapEntry({ key: sym('status'), val: nativeToScVal(status, { type: 'u32' }) }),
  ])

  /** A client whose simulations answer with `retval`, or fail with contract error `code`. */
  function stubbed(answer: { retval: xdr.ScVal } | { code: number }) {
    const client = new NoirAgentClient()
    const calls: string[] = []
    ;(client.server as { simulateTransaction: unknown }).simulateTransaction = async (tx: { operations: { func: xdr.HostFunction }[] }) => {
      calls.push(tx.operations[0].func.invokeContract().functionName().toString())
      return 'retval' in answer
        ? { result: { retval: answer.retval } }
        : { error: `HostError: Error(Contract, #${answer.code})` }
    }
    return { client, calls }
  }

  it('parseDeviceInfo decodes owner, agent, active and createdAt', () => {
    expect(parseDeviceInfo(deviceInfo(0, 1_760_000_000n))).toEqual({
      owner, agent, active: true, createdAt: new Date(1_760_000_000_000),
    })
    const inactive = parseDeviceInfo(deviceInfo(1, 0n))
    expect(inactive.active).toBe(false)
    expect(inactive.createdAt).toBeNull()
  })

  it('getDevice calls get_device and returns the record', async () => {
    const { client, calls } = stubbed({ retval: deviceInfo(0, 1_760_000_000n) })
    expect(await client.getDevice(HASH)).toMatchObject({ owner, agent, active: true })
    expect(calls).toEqual(['get_device'])
  })

  it('getDevice returns null for an unregistered device', async () => {
    const { client } = stubbed({ code: 2 }) // DeviceNotFound
    expect(await client.getDevice(HASH)).toBeNull()
  })

  it('isDeviceAuthorized calls is_authorized and returns the bool', async () => {
    const yes = stubbed({ retval: xdr.ScVal.scvBool(true) })
    expect(await yes.client.isDeviceAuthorized(HASH, agent)).toBe(true)
    expect(yes.calls).toEqual(['is_authorized'])
    const no = stubbed({ retval: xdr.ScVal.scvBool(false) })
    expect(await no.client.isDeviceAuthorized(HASH, agent)).toBe(false)
  })
})

describe('parsePolicy', () => {
  it('reads the period fields, defaulting to none for an old policy', () => {
    const p = parsePolicy({ agent, asset, max_amount: 5n, expires_at: 0n, period_secs: 86_400n, period_cap: 50n })
    expect([p.periodSecs, p.periodCap, p.expiresAt]).toEqual([86_400, 50n, null])
    const old = parsePolicy({ agent, asset, max_amount: 5n, expires_at: 0n })
    expect([old.periodSecs, old.periodCap]).toEqual([0, 0n])
  })
})

describe('payment requests (issues #C, #E, #F, #G)', () => {
  const merchantKp = Keypair.random()
  const net = TESTNET.networkPassphrase
  const NOW = Date.parse('2026-12-21T00:00:00Z')
  const make = (over: Partial<Parameters<typeof createPaymentRequest>[0]> = {}) =>
    createPaymentRequest({ network: net, deviceHash: HASH, merchant: merchantKp.publicKey(), asset, amount: 15_000_000n, label: 'Kape Shop', now: NOW, ...over })
  const at = (sec: number) => NOW + sec * 1000

  it('signs and verifies a fresh request', () => {
    const signed = signPaymentRequest(make(), merchantKp.secret())
    expect(signed.request.expiresAt - signed.request.createdAt).toBe(REQUEST_TTL_SEC)
    expect(verifyPaymentRequest(signed, { networkPassphrase: net, now: at(5) })).toEqual({ ok: true })
  })

  it('only the merchant being paid can sign', () => {
    expect(() => signPaymentRequest(make(), Keypair.random().secret())).toThrow(/merchant/)
  })

  it('rejects any field changed after signing', () => {
    const signed = signPaymentRequest(make(), merchantKp.secret())
    const tampered = { ...signed, request: { ...signed.request, amount: '999999999' } }
    expect(verifyPaymentRequest(tampered, { networkPassphrase: net, now: at(5) })).toEqual({ ok: false, reason: 'bad_signature' })
    const redirected = { ...signed, request: { ...signed.request, merchant: Keypair.random().publicKey() } }
    expect(verifyPaymentRequest(redirected, { networkPassphrase: net, now: at(5) })).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('rejects a missing signature, another network, and junk', () => {
    const signed = signPaymentRequest(make(), merchantKp.secret())
    expect(verifyPaymentRequest({ ...signed, signature: '' }, { networkPassphrase: net, now: at(5) }).ok).toBe(false)
    expect(verifyPaymentRequest(signed, { networkPassphrase: 'Public Global Stellar Network ; September 2015', now: at(5) }))
      .toEqual({ ok: false, reason: 'wrong_network' })
    expect(verifyPaymentRequest({ request: { v: 2 }, signature: 'x' } as never, { networkPassphrase: net })).toEqual({ ok: false, reason: 'invalid' })
  })

  it('expires after a minute and refuses a nonce it has already signed', () => {
    const signed = signPaymentRequest(make(), merchantKp.secret())
    expect(verifyPaymentRequest(signed, { networkPassphrase: net, now: at(61) })).toEqual({ ok: false, reason: 'expired' })
    const seen = new Set([signed.request.nonce])
    expect(verifyPaymentRequest(signed, { networkPassphrase: net, now: at(1), seenNonce: (n) => seen.has(n) }))
      .toEqual({ ok: false, reason: 'replayed' })
    expect(make().nonce).not.toBe(make().nonce)
  })

  it('refuses a request dated in the future or valid for too long', () => {
    const future = signPaymentRequest(make({ now: at(120) }), merchantKp.secret())
    expect(verifyPaymentRequest(future, { networkPassphrase: net, now: NOW })).toEqual({ ok: false, reason: 'not_yet_valid' })
    const r = make()
    const long = signPaymentRequest({ ...r, expiresAt: r.createdAt + 3600 }, merchantKp.secret())
    expect(verifyPaymentRequest(long, { networkPassphrase: net, now: at(1) })).toEqual({ ok: false, reason: 'too_long' })
  })

  const policy: NoirAgentPolicy = { agent, asset, maxAmount: 50_000_000n, expiresAt: null, periodSecs: 86_400, periodCap: 100_000_000n }
  const decide = (over: Partial<Parameters<typeof decidePaymentRequest>[0]> = {}) => decidePaymentRequest({
    request: make(), agent, policy, periodRemaining: 100_000_000n, escrowBalance: 200_000_000n, autoApproveCap: 20_000_000n, freshTap: true, ...over,
  })

  it('auto-approves at or under the card setting, asks above it', () => {
    expect(decide()).toEqual({ action: 'auto' })
    expect(decide({ autoApproveCap: 15_000_000n })).toEqual({ action: 'auto' })
    expect(decide({ autoApproveCap: 0n })).toEqual({ action: 'confirm' })
  })

  it('never auto-approves without a fresh NTAG 424 tap proof (a card ID alone proves nothing)', () => {
    expect(decide({ freshTap: false })).toEqual({ action: 'confirm' })
    expect(decide({ freshTap: undefined })).toEqual({ action: 'confirm' })
  })

  it('refuses what the contract would refuse', () => {
    expect(decide({ policy: null })).toEqual({ action: 'refuse', reason: 'no_agent' })
    expect(decide({ agent: merchant })).toEqual({ action: 'refuse', reason: 'wrong_agent' })
    expect(decide({ request: make({ amount: 60_000_000n }) })).toEqual({ action: 'refuse', reason: 'over_limit' })
    expect(decide({ periodRemaining: 10_000_000n })).toEqual({ action: 'refuse', reason: 'over_period_cap' })
    expect(decide({ escrowBalance: 1n })).toEqual({ action: 'refuse', reason: 'insufficient_escrow' })
    expect(decide({ policy: { ...policy, expiresAt: new Date('2020-01-01') } })).toEqual({ action: 'refuse', reason: 'expired' })
    expect(decide({ periodRemaining: null, request: make({ amount: 50_000_000n }), autoApproveCap: 0n })).toEqual({ action: 'confirm' })
  })

  it('keeps authorize nonces increasing', () => {
    expect(nextAuthorizeNonce(null, 1000)).toBe(1000n)
    expect(nextAuthorizeNonce(5000n, 1000)).toBe(5001n)
    expect(nextAuthorizeNonce(999n, 1000)).toBe(1000n)
  })
})

describe('NTAG 424 DNA SUN (AN12196 example, all-zero keys)', () => {
  const keys = { metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16) }
  const sun = { picc: 'ef963ff7828658a599f3041510671e88', cmac: '94eed9ee65337086' }

  it('decrypts the UID and counter and checks the MAC', () => {
    expect(verifySun(sun, keys)).toEqual({ ok: true, uid: '04de5f1eacc040', counter: 61 })
  })
  it('refuses a changed MAC, wrong keys, another card and a replayed counter', () => {
    expect(verifySun({ ...sun, cmac: '94eed9ee65337087' }, keys)).toEqual({ ok: false, reason: 'bad_mac' })
    expect(verifySun(sun, { ...keys, fileReadKey: '01'.repeat(16) })).toEqual({ ok: false, reason: 'bad_mac' })
    expect(verifySun(sun, { ...keys, metaReadKey: '01'.repeat(16) }).ok).toBe(false)
    expect(verifySun(sun, keys, { expectedUid: '04:11:22:33:44:55:66' })).toEqual({ ok: false, reason: 'uid_mismatch' })
    expect(verifySun(sun, keys, { expectedUid: '04:DE:5F:1E:AC:C0:40', lastCounter: 61 })).toEqual({ ok: false, reason: 'replayed' })
    expect(verifySun(sun, keys, { lastCounter: 60 }).ok).toBe(true)
  })
  it('reads the proof from the card URL', () => {
    expect(parseSunUrl('https://noir.example/t?picc_data=EF963FF7828658A599F3041510671E88&cmac=94EED9EE65337086')).toEqual(sun)
    expect(parseSunUrl('https://noir.example/t?uid=04DE')).toBeNull()
  })
})

describe('NTAG 424 DNA key diversification (AN10922) and SUN round trip', () => {
  it('matches the AN10922 AES-128 example', () => {
    const m = Uint8Array.from(Buffer.from('04782E21801D803042F54E585020416275', 'hex'))
    expect(diversifyKey('00112233445566778899AABBCCDDEEFF', m)).toBe('a8dd63a3b89d54b37ca802473fda9175')
  })
  it('handles the unpadded 31-byte case and refuses bad input', () => {
    expect(diversifyKey('00'.repeat(16), new Uint8Array(31).fill(7))).toMatch(/^[0-9a-f]{32}$/)
    expect(() => diversifyKey('00'.repeat(16), new Uint8Array(32))).toThrow()
    expect(() => diversifyKey('00'.repeat(16), new Uint8Array(0))).toThrow()
    expect(() => diversifyKey('00'.repeat(15), new Uint8Array(4))).toThrow(/16 bytes/)
  })

  const master = '0f'.repeat(16)
  const uid = '04a1b2c3d4e5f6'
  it('derives distinct keys per slot and per card, the same every time', () => {
    const a = deriveCardKeys(master, uid)
    expect(new Set([a.appMasterKey, a.metaReadKey, a.fileReadKey]).size).toBe(3)
    expect(deriveCardKeys(master, '04:A1:B2:C3:D4:E5:F6')).toEqual(a)
    expect(deriveCardKeys(master, '04a1b2c3d4e5f7').fileReadKey).not.toBe(a.fileReadKey)
    expect(() => deriveCardKeys(master, '04a1b2')).toThrow(/7 bytes/)
  })
  it('a genuine tap verifies; a clone, a replay and a tampered tap do not', () => {
    const keys = deriveCardKeys(master, uid)
    const tap = makeSunMessage(keys, uid, 5)
    expect(verifySun(tap, keys, { expectedUid: uid, lastCounter: 4 })).toEqual({ ok: true, uid, counter: 5 })
    // replayed: same message again after it was accepted
    expect(verifySun(tap, keys, { expectedUid: uid, lastCounter: 5 })).toEqual({ ok: false, reason: 'replayed' })
    // out of order: an older tap
    expect(verifySun(makeSunMessage(keys, uid, 3), keys, { expectedUid: uid, lastCounter: 5 })).toEqual({ ok: false, reason: 'replayed' })
    // cloned: copied UID, but the copier lacks this card's keys
    const cloneKeys = deriveCardKeys('ee'.repeat(16), uid)
    expect(verifySun(makeSunMessage(cloneKeys, uid, 6), keys, { expectedUid: uid, lastCounter: 5 }).ok).toBe(false)
    // tampered: one bit of the MAC or the PICC data changed
    const flip = (h: string) => (h.slice(0, -1) + ((parseInt(h.slice(-1), 16) ^ 1).toString(16)))
    expect(verifySun({ ...tap, cmac: flip(tap.cmac) }, keys).ok).toBe(false)
    expect(verifySun({ ...tap, picc: flip(tap.picc) }, keys).ok).toBe(false)
    // another card's genuine tap, keyed for that card, is refused for this one
    const other = '04000000000001'
    expect(verifySun(makeSunMessage(deriveCardKeys(master, other), other, 9), keys, { expectedUid: uid }).ok).toBe(false)
  })
  it('reproduces the AN12196 example message from its inputs', () => {
    const zero = { metaReadKey: '00'.repeat(16), fileReadKey: '00'.repeat(16) }
    const r = verifySun({ picc: 'ef963ff7828658a599f3041510671e88', cmac: '94eed9ee65337086' }, zero)
    expect(r.ok).toBe(true)
    expect(makeSunMessage(zero, '04de5f1eacc040', 61).cmac).toBe('94eed9ee65337086')
  })
})

describe('requestAuthSubject', () => {
  it('binds method, path and the exact body', async () => {
    const { requestAuthSubject } = await import('../src/index.js')
    const a = requestAuthSubject('post', '/v1/gaian/orders', '{"quoteId":"qt_1"}')
    expect(a).toMatch(/^POST \/v1\/gaian\/orders [0-9a-f]{64}$/)
    expect(requestAuthSubject('POST', '/v1/gaian/orders', '{"quoteId":"qt_2"}')).not.toBe(a)
    // SHA-256 of the empty string
    expect(requestAuthSubject('GET', '/x', '')).toBe('GET /x e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })
})

describe('getEvents start ledger', () => {
  it('reads the latest ledger from getHealth, never getLatestLedger', async () => {
    // getLatestLedger decodes the full LedgerHeader and throws on header values an
    // older stellar-sdk does not know ("unknown StellarValueType member for value 3").
    const client = new NoirAgentClient()
    const server = client.server as unknown as Record<string, unknown>
    let startLedger: number | undefined
    server.getLatestLedger = async () => { throw new Error('XDR Read Error: unknown StellarValueType member for value 3') }
    server.getHealth = async () => ({ status: 'healthy', latestLedger: 1234, oldestLedger: 1, ledgerRetentionWindow: 1 })
    server.getEvents = async (req: { startLedger?: number }) => {
      startLedger = req.startLedger
      return { events: [], cursor: '', latestLedger: 1234 }
    }
    const page = await client.getEvents()
    expect(startLedger).toBe(1234)
    expect(page.latestLedger).toBe(1234)
  })
})
