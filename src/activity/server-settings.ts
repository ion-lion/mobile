import type {SecretStore} from '../identity'
import {normalizeNotifyUrl} from './client'

export const NOTIFICATION_SERVER_SETTINGS = 'seed-notification-servers'
const NOTIFY_API_PATH = '/hm/api/notify'

/** Keep stricter rules for user-entered overrides than for site-provided HTTP test defaults. */
export function notificationServerCandidate(input: string): string | null {
  const text = input.trim()
  if (!text) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('Enter a valid notification server URL.')
  }
  if (url.protocol !== 'https:') throw new Error('Use an https:// server URL.')
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Enter a server URL without credentials, a query or a fragment.')
  }
  const path = url.pathname.replace(/\/+$/, '')
  if (path && !path.endsWith(NOTIFY_API_PATH)) {
    throw new Error('Enter the server address or its /hm/api/notify URL.')
  }
  return normalizeNotifyUrl(url.href)
}

/** Standalone and hosted Notify expose the same unsigned canonical health leaf. */
export async function checkNotificationServer(input: string, request: typeof fetch = fetch): Promise<string | null> {
  const candidate = notificationServerCandidate(input)
  if (!candidate) return null
  const health = new URL(candidate)
  health.pathname = `${health.pathname.endsWith(NOTIFY_API_PATH) ? health.pathname : NOTIFY_API_PATH}/health`
  let response: Response
  try {
    response = await request(health.href, {credentials: 'omit', redirect: 'error', exactTimeout: 15000} as RequestInit)
  } catch {
    throw new Error('Could not check this notification server. Check the address or try again.')
  }
  const data: unknown = response.ok ? await response.json().catch(() => null) : null
  if (
    !data ||
    typeof data !== 'object' ||
    !('service' in data) ||
    data.service !== 'notify' ||
    !('status' in data) ||
    data.status !== 'ok'
  ) {
    throw new Error('This server is not a notification service.')
  }
  return candidate
}

function readOverrides(store: SecretStore): Map<string, string> {
  const raw = store.get(NOTIFICATION_SERVER_SETTINGS)
  if (raw == null) return new Map()
  try {
    const entries: unknown = JSON.parse(raw)
    if (!Array.isArray(entries)) throw new Error()
    const result = new Map<string, string>()
    for (const row of entries) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !row[0] || typeof row[1] !== 'string') {
        throw new Error()
      }
      const url = notificationServerCandidate(row[1])
      if (!url) throw new Error()
      result.set(row[0], url)
    }
    return result
  } catch {
    throw new Error('Notification server settings could not be read.')
  }
}

export function getNotificationServerOverride(store: SecretStore, account: string): string | null {
  return readOverrides(store).get(account) ?? null
}

/** Call after a successful check, and only while the original edit still owns the save. */
export function saveNotificationServerOverride(store: SecretStore, account: string, candidate: string | null): void {
  if (!account) throw new Error('Choose an identity to manage activity.')
  const url = candidate == null ? null : notificationServerCandidate(candidate)
  const overrides = readOverrides(store)
  if (url) overrides.set(account, url)
  else overrides.delete(account)
  try {
    store.set(NOTIFICATION_SERVER_SETTINGS, JSON.stringify([...overrides]))
  } catch {
    throw new Error('Could not save the notification server. Try again.')
  }
}
