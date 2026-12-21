import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The gateway client only handles notifications: nothing that moves funds,
// no login, no app-embedded API key.
async function client(url: string) {
  vi.resetModules()
  vi.stubEnv('EXPO_PUBLIC_RELAY_URL', url)
  return (await import('@/services/api')).apiService
}

describe('API Service (Noir gateway client)', () => {
  beforeEach(() => { global.fetch = vi.fn() })
  afterEach(() => { vi.unstubAllEnvs() })

  it('registers the push token with the configured gateway, without credentials', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) })
    const api = await client('https://gw.example/')
    await api.registerPushToken('ExponentPushToken[x]')
    const [url, init] = (global.fetch as any).mock.calls[0]
    expect(url).toBe('https://gw.example/notifications/register')
    expect(JSON.parse(init.body)).toEqual({ token: 'ExponentPushToken[x]', platform: 'expo' })
    expect(init.headers['x-api-key']).toBeUndefined()
    expect(init.headers.Authorization).toBeUndefined()
  })

  it('exposes the HTTP status on errors (404 = the gateway keeps no such record)', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({ ok: false, status: 404, text: () => Promise.resolve('') })
    const api = await client('https://gw.example')
    await expect(api.request('/auth/account', { method: 'DELETE' })).rejects.toMatchObject({ status: 404 })
  })

  it('makes no network call when no gateway is configured', async () => {
    const api = await client('')
    expect(api.configured).toBe(false)
    await expect(api.getNotifications()).rejects.toMatchObject({ status: 0 })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('has no methods that log in, hold balances or submit payments', async () => {
    const api: any = await client('https://gw.example')
    for (const m of ['signup', 'login', 'setToken', 'payViaBackend', 'getBalance', 'getTransactions', 'tapPay', 'provisionCard']) {
      expect(api[m]).toBeUndefined()
    }
  })
})
