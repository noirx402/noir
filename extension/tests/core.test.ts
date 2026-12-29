import { describe, it, expect } from 'vitest'
import {
  Account, Address, Asset, Claimant, Contract, hash, Keypair, Networks, nativeToScVal, Operation, TransactionBuilder, xdr,
} from '@stellar/stellar-sdk'
import { deriveAgent, deriveKeypair, seedOf } from '../src/shared/hd'
import {
  buildPolicy, deviceHashOf, isContractAccount, isPayee, matchIncoming, normalizeUid, parsePaymentRequest, uidFromReader, parseAmount, paymentUri, spendable, toActivity, toAmount,
} from '../src/shared/noir'
import { open, seal } from '../src/shared/vault'
import { messageHash, signAuthEntry, signMessage, signTransaction, SigningError } from '../src/shared/signing'
import { describeAuthEntry, describeTransaction } from '../src/shared/describe'

// SEP-5 test 1 (12 words): https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0005.md
const MNEMONIC = 'illness spike retreat truth genius clock brain pass fit cave bargain toe'

describe('SEP-5 derivation', () => {
  it('matches the spec vectors', async () => {
    const k0 = await deriveKeypair(MNEMONIC, 0)
    expect(k0.publicKey()).toBe('GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6')
    expect(k0.secret()).toBe('SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN')
    const k1 = await deriveKeypair(MNEMONIC, 1)
    expect(k1.publicKey()).not.toBe(k0.publicKey())
  })
  it('ignores case and extra spaces', async () => {
    const a = await deriveKeypair(MNEMONIC)
    const b = await deriveKeypair(`  ${MNEMONIC.toUpperCase().replace(/ /g, '   ')} `)
    expect(b.publicKey()).toBe(a.publicKey())
  })
})

describe('vault', () => {
  it('round-trips and rejects a wrong password', async () => {
    const v = await seal(MNEMONIC, 'correct horse', 1000)
    expect(v.data).not.toContain('illness')
    expect(await open(v, 'correct horse')).toBe(MNEMONIC)
    expect(await open(v, 'wrong')).toBeNull()
  })
  it('uses a fresh salt and IV each time', async () => {
    const [a, b] = [await seal('x', 'p', 1000), await seal('x', 'p', 1000)]
    expect(a.kdf.salt).not.toBe(b.kdf.salt)
    expect(a.iv).not.toBe(b.iv)
  })
})

describe('signing', () => {
  const kp = Keypair.random()
  const contract = 'CDGWVPYSBTTXPDLX667MGNVQGNEZHHLUKTLOIXWWOBOT5TUOFAMARH5S'

  const tx = () => new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '12.5' }))
    .setTimeout(60).build()

  it('signs a transaction for the wallet network', () => {
    const signed = TransactionBuilder.fromXDR(signTransaction(kp, tx().toXDR(), Networks.TESTNET), Networks.TESTNET)
    expect(signed.signatures).toHaveLength(1)
    expect(kp.verify(signed.hash(), signed.signatures[0].signature())).toBe(true)
  })

  const preimage = (passphrase: string) => xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(passphrase)),
      nonce: xdr.Int64.fromString('7'),
      signatureExpirationLedger: 1000,
      invocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: 'authorize',
          args: [nativeToScVal(5n, { type: 'i128' })],
        })),
        subInvocations: [],
      }),
    }),
  ).toXDR('base64')

  it('signs a SEP-43 auth entry over sha256(preimage)', () => {
    const entry = preimage(Networks.TESTNET)
    const sig = Buffer.from(signAuthEntry(kp, entry, Networks.TESTNET), 'base64')
    expect(kp.verify(hash(Buffer.from(entry, 'base64')), sig)).toBe(true)
  })

  it('refuses an auth entry for another network', () => {
    expect(() => signAuthEntry(kp, preimage(Networks.PUBLIC), Networks.TESTNET)).toThrow(SigningError)
  })

  it('signs SEP-53 messages', () => {
    const sig = Buffer.from(signMessage(kp, 'Hello, World!'), 'base64')
    expect(kp.verify(messageHash('Hello, World!'), sig)).toBe(true)
    expect(messageHash('Hello, World!').length).toBe(32)
  })

  it('describes what is being signed', () => {
    const d = describeTransaction(tx().toXDR(), Networks.TESTNET, kp.publicKey())
    expect(d.rows.some((r) => r.label === 'Payment' && r.value.startsWith('12.5 XLM'))).toBe(true)
    expect(d.warnings).toHaveLength(0)
    const other = describeTransaction(tx().toXDR(), Networks.TESTNET, Keypair.random().publicKey())
    expect(other.warnings[0]).toMatch(/not your wallet/)
    const a = describeAuthEntry(preimage(Networks.TESTNET))
    expect(a.rows.find((r) => r.label === 'Call · Function')?.value).toBe('authorize')
    expect(a.rows.find((r) => r.label === 'Call')?.value).toBe(contract)
    void Contract
  })

  it('shows every nested call and flags a transfer of my funds', () => {
    const me = kp.publicKey()
    const call = (fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) => new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
        contractAddress: new Address(contract).toScAddress(), functionName: fn, args,
      })),
      subInvocations: subs,
    })
    const thief = Keypair.random().publicKey()
    const nested = call('swap', [], [call('transfer', [new Address(me).toScVal(), new Address(thief).toScVal(), nativeToScVal(999n, { type: 'i128' })])])
    const entry = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(Networks.TESTNET)), nonce: xdr.Int64.fromString('1'), signatureExpirationLedger: 10, invocation: nested,
    })).toXDR('base64')
    const d = describeAuthEntry(entry, me)
    expect(d.rows.find((r) => r.label === 'Call › 1 · Function')?.value).toBe('transfer')
    expect(d.rows.some((r) => r.value.includes(thief))).toBe(true)
    expect(d.warnings.join(' ')).toMatch(/transfer .* from your wallet/)
  })

  it('spells out signer changes and warns on operations it cannot show', () => {
    const me = kp.publicKey()
    const attacker = Keypair.random().publicKey()
    const build = (op: xdr.Operation) => new TransactionBuilder(new Account(me, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(op).setTimeout(60).build().toXDR()
    const d = describeTransaction(build(Operation.setOptions({ signer: { ed25519PublicKey: attacker, weight: 255 } })), Networks.TESTNET, me)
    expect(d.rows.some((r) => r.value.includes(`Add signer ${attacker} (weight 255)`))).toBe(true)
    expect(d.warnings.join(' ')).toMatch(/adds .* as a signer/)
    const m = describeTransaction(build(Operation.setOptions({ masterWeight: 0 })), Networks.TESTNET, me)
    expect(m.warnings.join(' ')).toMatch(/disables your own key/)
    const cb = describeTransaction(build(Operation.createClaimableBalance({
      asset: Asset.native(), amount: '100', claimants: [new Claimant(attacker, Claimant.predicateUnconditional())],
    })), Networks.TESTNET, me)
    expect(cb.rows.some((r) => r.value.startsWith('100 XLM claimable by'))).toBe(true)
    expect(cb.warnings.join(' ')).toMatch(/another account can claim/)
    const unknown = describeTransaction(build(Operation.bumpSequence({ bumpTo: '99' })), Networks.TESTNET, me)
    expect(unknown.warnings.join(' ')).toMatch(/can't show what the operation "bumpSequence" does/)
  })
})

// Reference values from the app's own libraries (bip39 + ed25519-hd-key,
// frontend/src/services/wallet.ts deriveAgentAt) for the SEP-5 test phrase.
describe('card agents', () => {
  it('derive at m/44\'/148\'/0\'/n\' like the app', async () => {
    const seed = await seedOf(MNEMONIC)
    expect((await deriveAgent(seed, 1)).publicKey()).toBe('GDVCNE2RHCXVXIY4L5HAGY722QDGLSXLNMP4CHV3GFLX7TSS6AVYP5Y2')
    expect((await deriveAgent(seed, 2)).publicKey()).toBe('GDDP5SLXR4HZKG6DXQK46SNDLOU3SKQXPSDXX57FLTHORZDLJHTGJMJC')
  })
})

describe('card UIDs', () => {
  it('normalize to the app’s uppercase hex and hash the same way', async () => {
    expect(normalizeUid('04:a2:b3:c4:d5:e6:80')).toBe('04A2B3C4D5E680')
    expect(normalizeUid(' 04 A2-B3c4d5e680 ')).toBe('04A2B3C4D5E680')
    // sha256("04A2B3C4D5E680"), as frontend/src/lib/cardTap.ts hashTagUid
    expect(await deviceHashOf('04:A2:B3:C4:D5:E6:80')).toBe('e752045567ed2166783518b2b79986743900974e91af7a9fa3fd16fae6c4771e')
  })
  it('reject things that are not a UID', () => {
    for (const bad of ['', 'xyz', '04A', '04A2B3', '00'.repeat(11)]) expect(() => normalizeUid(bad)).toThrow()
  })
})

describe('policies', () => {
  it('turn UI choices into contract values', () => {
    expect(buildPolicy(10, 0)).toEqual({ maxAmount: 100_000_000n, expiresAt: null, periodSecs: 0, periodCap: 0n })
    expect(buildPolicy(0, 7, 0, 0).expiresAt?.getTime()).toBe(7 * 86_400_000)
    expect(() => buildPolicy(-1, 0)).toThrow()
    // Daily limit: a 24-hour window, never below the per-tap limit.
    expect(buildPolicy(10, 0, 50)).toMatchObject({ periodSecs: 86_400, periodCap: 500_000_000n })
    expect(() => buildPolicy(100, 0, 50)).toThrow(/daily/)
    expect(() => buildPolicy(10, 0, -1)).toThrow()
  })
})

describe('amounts', () => {
  it('parse, format and respect the reserve', () => {
    expect(parseAmount('12.5')).toBe(12.5)
    for (const bad of ['0', '-1', '1.12345678', 'abc', '']) expect(() => parseAmount(bad)).toThrow()
    expect(toAmount(12.5)).toBe('12.5')
    expect(toAmount(3)).toBe('3')
    expect(spendable(10, 0)).toBeCloseTo(8.99999)
    expect(spendable(1, 2)).toBe(0)
  })
})

describe('payment requests', () => {
  const G = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6'
  it('round-trip SEP-7 like the app’s Receive QR', () => {
    const uri = paymentUri({ destination: G, amount: '10.50', memo: 'coffee' })
    expect(uri).toBe(`web+stellar:pay?destination=${G}&amount=10.5&memo=coffee&memo_type=MEMO_TEXT`)
    expect(parsePaymentRequest(uri)).toEqual({ destination: G, amount: '10.5', memo: 'coffee' })
  })
  it('accept a bare or legacy address, refuse other assets', () => {
    expect(parsePaymentRequest(G)).toEqual({ destination: G })
    // An exchange deposit with an ID memo must not lose its memo silently.
    expect(parsePaymentRequest(`web+stellar:pay?destination=${G}&amount=5&memo=12345&memo_type=MEMO_ID`)).toBeNull()
    expect(parsePaymentRequest(`${G}?asset=XLM`)).toEqual({ destination: G })
    expect(parsePaymentRequest(`web+stellar:pay?destination=${G}&asset_code=USDC`)).toBeNull()
    expect(parsePaymentRequest('hello')).toBeNull()
  })
})

describe('activity', () => {
  const me = 'GME'
  const tx = { memo: 'hi', memo_type: 'text', fee_charged: '100', successful: true }
  const base = { id: '1', created_at: '2026-10-22T00:00:00Z', transaction_hash: 'abc', transaction: tx }
  it('reads payments from either side', () => {
    expect(toActivity({ ...base, type: 'payment', from: me, to: 'GYOU', amount: '5.0000000', asset_type: 'native' }, me))
      .toMatchObject({ direction: 'out', title: 'Sent', amount: 5, asset: 'XLM', counterparty: 'GYOU', memo: 'hi', feeXlm: 0.00001 })
    expect(toActivity({ ...base, type: 'payment', from: 'GYOU', to: me, amount: '2', asset_type: 'native' }, me))
      .toMatchObject({ direction: 'in', title: 'Received', counterparty: 'GYOU' })
  })
  it('reads account creation and escrow deposits', () => {
    expect(toActivity({ ...base, type: 'create_account', funder: me, account: 'GAGENT', starting_balance: '1' }, me))
      .toMatchObject({ direction: 'out', title: 'Opened an account', amount: 1, counterparty: 'GAGENT' })
    expect(toActivity({ ...base, type: 'invoke_host_function', asset_balance_changes: [{ from: me, to: 'CESCROW', amount: '3', asset_type: 'native' }] }, me))
      .toMatchObject({ direction: 'out', title: 'Contract deposit', amount: 3, counterparty: 'CESCROW' })
    expect(toActivity({ ...base, type: 'invoke_host_function' }, me)).toMatchObject({ title: 'Contract call', amount: null })
  })
})

describe('USB reader formats', () => {
  it('reads hex as typed, with or without separators', () => {
    expect(uidFromReader('04a2b3c4d5e680')).toBe('04A2B3C4D5E680')
    expect(uidFromReader('04:A2:B3:C4:D5:E6:80', 'hex')).toBe('04A2B3C4D5E680')
  })
  it('turns a decimal 7-byte UID back into hex, keeping the leading zero byte', () => {
    expect(uidFromReader(String(0x04a2b3c4d5e680n), 'dec')).toBe('04A2B3C4D5E680')
  })
  it('handles readers that reverse the bytes before printing decimal', () => {
    expect(uidFromReader(String(0x80e6d5c4b3a204n), 'dec-rev')).toBe('04A2B3C4D5E680')
    // 4-byte (classic MIFARE) UIDs pad to 4 bytes, not 7.
    expect(uidFromReader(String(0x0d0c0b0an), 'dec-rev')).toBe('0A0B0C0D')
  })
  it('gives the same device hash as the UID typed in hex', async () => {
    expect(await deviceHashOf(uidFromReader(String(0x04a2b3c4d5e680n), 'dec'))).toBe(await deviceHashOf('04:a2:b3:c4:d5:e6:80'))
  })
  it('refuses non-decimal input in a decimal format', () => {
    expect(() => uidFromReader('04A2B3', 'dec')).toThrow(/decimal/)
  })
})

describe('QR payment request matching', () => {
  const me = Keypair.random().publicKey()
  const them = Keypair.random().publicKey()
  const pay = (amount: string, extra: Record<string, string> = {}) => ({ id: '1', type: 'payment', transaction_hash: 'h1', to: me, from: them, amount, asset_type: 'native', ...extra })
  it('settles on an XLM payment that covers the amount', () => {
    expect(matchIncoming([pay('5.0000000')], me, 5)).toEqual({ hash: 'h1', from: them, amount: 5 })
    expect(matchIncoming([pay('4.9')], me, 5)).toBeNull()
  })
  it('takes any amount when none was requested, and counts account creation', () => {
    expect(matchIncoming([pay('0.1')], me, 0)?.amount).toBe(0.1)
    expect(matchIncoming([{ id: '2', type: 'create_account', transaction_hash: 'h2', account: me, funder: them, starting_balance: '10' }], me, 5)?.hash).toBe('h2')
  })
  it('ignores outgoing payments, other assets and self-payments', () => {
    expect(matchIncoming([pay('9', { to: them, from: me })], me, 1)).toBeNull()
    expect(matchIncoming([pay('9', { asset_type: 'credit_alphanum4' })], me, 1)).toBeNull()
    expect(matchIncoming([pay('9', { from: me })], me, 1)).toBeNull()
  })
})

describe('password throttling', async () => {
  const { afterFailure, lockoutMs, waitMessage, FREE_TRIES } = await import('../src/shared/guard')
  it('allows a few free tries, then doubles the wait up to an hour', () => {
    expect(lockoutMs(FREE_TRIES - 1)).toBe(0)
    expect(lockoutMs(FREE_TRIES)).toBe(30_000)
    expect(lockoutMs(FREE_TRIES + 1)).toBe(60_000)
    expect(lockoutMs(FREE_TRIES + 20)).toBe(3_600_000)
  })
  it('counts failures and blocks until the wait is over', () => {
    let a = undefined as ReturnType<typeof afterFailure> | undefined
    for (let i = 0; i < FREE_TRIES - 1; i++) a = afterFailure(a, 1000)
    expect(waitMessage(a, 1000)).toBeNull()
    a = afterFailure(a, 1000)
    expect(waitMessage(a, 1000)).toBe('Too many wrong passwords. Try again in 30 seconds.')
    expect(waitMessage(a, 1000 + 30_000)).toBeNull()
  })
})

describe('describing transactions', () => {
  const me = Keypair.random().publicKey()
  const to = Keypair.random().publicKey()
  const usdc = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
  const build = (op: xdr.Operation, opts: { fee?: string; timeout?: number } = {}) =>
    new TransactionBuilder(new Account(me, '1'), { fee: opts.fee ?? '100', networkPassphrase: Networks.TESTNET })
      .addOperation(op).setTimeout(opts.timeout ?? 120).build().toXDR()

  it('spells out a path payment (XLM paying an exact USDC amount)', () => {
    const d = describeTransaction(build(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '101', destination: to, destAsset: usdc, destAmount: '10', path: [] })), Networks.TESTNET, me)
    expect(d.rows.find((r) => r.label === 'Swap and pay')?.value).toBe(`Up to 101 XLM → exactly 10 USDC to ${to}`)
    expect(d.rows.find((r) => r.label === 'Expires')?.value).toMatch(/minutes/)
    expect(d.warnings).toEqual([])
  })
  it('warns about a huge fee and a transaction that never expires', () => {
    const d = describeTransaction(build(Operation.payment({ destination: to, asset: Asset.native(), amount: '1' }), { fee: '50000000', timeout: 0 }), Networks.TESTNET, me)
    expect(d.warnings.some((w) => w.includes('5 XLM'))).toBe(true)
    expect(d.warnings.some((w) => w.includes('never expires'))).toBe(true)
  })
})

describe('smart-wallet recipients', () => {
  const G = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6'
  const C = 'CBL6535TKW3GAH7Z2PSBGJTBIJLPSNJ3ZEIWW4EZZ77YODTZKTR5NWQH'
  it('Send pays G and C addresses, and nothing else', () => {
    expect(isPayee(G)).toBe(true)
    expect(isPayee(` ${C} `)).toBe(true)
    expect(isContractAccount(C)).toBe(true)
    expect(isContractAccount(G)).toBe(false)
    expect(isPayee(C.slice(0, 55) + 'A')).toBe(false)
    expect(isPayee('S' + G.slice(1))).toBe(false)
    expect(isPayee('')).toBe(false)
  })
})
