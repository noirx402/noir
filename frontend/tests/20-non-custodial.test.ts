/**
 * Non-custodial guard. Noir's server may relay, index or fee-bump, but it must
 * never hold a user key, sign a user payment, or pay on a card's ID alone.
 * These tests fail if a server-signed card flow or an in-app exchange
 * (PDAX) creeps back into the app.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import path from 'path'

const ROOT = path.resolve(__dirname, '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(name) ? [full] : []
  })
}

const files = [...sourceFiles(path.join(ROOT, 'src')), ...sourceFiles(path.join(ROOT, 'app'))]

// Server endpoints that create, hold or sign with a card's key, or pay on a card ID.
const CUSTODIAL_ENDPOINTS = ['/cards/provision', '/cards/revoke', '/payment/tap', '/devices/register', '/payments/initiate', '/payments/batch']

describe('Non-custodial guard', () => {
  it.each(CUSTODIAL_ENDPOINTS)('no app code calls %s', (endpoint) => {
    const hits = files.filter((f) => readFileSync(f, 'utf8').includes(endpoint))
    expect(hits.map((f) => path.relative(ROOT, f))).toEqual([])
  })

  it('no app code references PDAX', () => {
    const hits = files.filter((f) => /pdax/i.test(readFileSync(f, 'utf8')))
    expect(hits.map((f) => path.relative(ROOT, f))).toEqual([])
  })

  it('the API client has no server-signing or exchange methods', async () => {
    const { apiService } = await import('@/services/api')
    for (const m of ['provisionCard', 'tapPay', 'revokeCard', 'registerPaymentDevice', 'registerDevice', 'initiatePayment', 'batchPayments', 'pdaxQuote', 'pdaxCashIn', 'pdaxCashOut', 'pdaxBalance']) {
      expect((apiService as any)[m], m).toBeUndefined()
    }
  })
})
