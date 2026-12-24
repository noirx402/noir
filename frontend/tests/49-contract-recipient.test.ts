// Send pays contract accounts (C...): smart, passkey and post-quantum (ML-DSA)
// wallets. The live payment is in testnet/contract-account.testnet.ts.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isValidStellarAddress, isContractAddress, isValidRecipient, decimalToStroops } from '@/lib/stellarAccount'

const G = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6'
const C = 'CBL6535TKW3GAH7Z2PSBGJTBIJLPSNJ3ZEIWW4EZZ77YODTZKTR5NWQH'
const src = (f: string) => readFileSync(path.resolve(__dirname, '..', f), 'utf8')

describe('contract-account recipients', () => {
  it('accepts G and C addresses, and nothing else', () => {
    expect(isValidRecipient(G)).toBe(true)
    expect(isValidRecipient(C)).toBe(true)
    expect(isValidRecipient(` ${C} `)).toBe(true)
    expect(isContractAddress(G)).toBe(false)
    expect(isContractAddress(C)).toBe(true)
    expect(isValidRecipient(C.slice(0, 55) + 'A')).toBe(false) // bad checksum
    expect(isValidRecipient('SB' + G.slice(2))).toBe(false) // a secret seed is never a recipient
    expect(isValidRecipient('')).toBe(false)
    // Issuers, Gaian sign-in and merchant payment requests stay G-only: they are Ed25519 keys.
    expect(isValidStellarAddress(C)).toBe(false)
  })

  it('converts decimal amounts to stroops exactly', () => {
    expect(decimalToStroops('1')).toBe(10_000_000n)
    expect(decimalToStroops('12.5')).toBe(125_000_000n)
    expect(decimalToStroops('0.0000001')).toBe(1n)
    expect(decimalToStroops('922337203685.4775807')).toBe(9_223_372_036_854_775_807n)
    for (const bad of ['', '-1', '1.12345678', '1e3', '.5', 'abc']) expect(() => decimalToStroops(bad)).toThrow()
  })

  it('pays a C address through the token contract, never a classic Payment, and refuses a memo', () => {
    const s = src('src/services/stellar-service.ts')
    const branch = s.slice(s.indexOf('if (StrKey.isValidContract(params.destination))'), s.indexOf('// Verify destination exists'))
    expect(branch).toContain("method: 'transfer'")
    expect(branch).toContain('don’t use memos')
    expect(branch).not.toContain('Operation.payment')
  })

  it('Send shows the quoted Soroban fee for a smart wallet and sends no memo', () => {
    const s = src('src/screens/SendScreen.tsx')
    expect(s).toContain('isValidRecipient(trimmedRecipient)')
    expect(s).toContain('stellarService.contractTransferFeeXlm(')
    expect(s).toMatch(/memoValid = toContract \? !qrMemo && !note\.trim\(\)/)
    expect(s).toContain('start with G (an account) or C (a smart wallet)')
  })
})
