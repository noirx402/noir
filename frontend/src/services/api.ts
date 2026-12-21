import { Config } from '@/constants/config'
import { Notification } from '@/types'

/**
 * Client for Noir's hosted gateway (sdk/noir-api). The gateway holds no user
 * keys and never signs, submits or receives a user payment: everything that
 * moves funds is signed on this device and sent to Stellar directly. Only
 * notifications go through here.
 */
class ApiService {
  private baseUrl: string

  constructor() {
    this.baseUrl = Config.apiBaseUrl
  }

  get configured(): boolean {
    return !!this.baseUrl
  }

  async request<T>(
    path: string,
    options: RequestInit = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    }

    if (!this.baseUrl) throw Object.assign(new Error('No Noir gateway configured'), { status: 0 })
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...options,
      headers,
    })

    if (!res.ok) {
      const error = await res.text()
      // Callers can tell "this server has no such route/record" (404) from a failure.
      throw Object.assign(new Error(error || `HTTP ${res.status}`), { status: res.status })
    }

    return res.json()
  }

  // Notifications
  async getNotifications() {
    return this.request<{ notifications: Notification[] }>('/notifications')
  }

  // Push Notifications
  async registerPushToken(token: string) {
    return this.request<{ ok: boolean }>('/notifications/register', {
      method: 'POST',
      body: JSON.stringify({ token, platform: 'expo' }),
    })
  }
}

export const apiService = new ApiService()
