import {expect, test} from 'bun:test'
import type {SecretStore} from '../../identity'
import {
  checkNotificationServer,
  getNotificationServerOverride,
  NOTIFICATION_SERVER_SETTINGS,
  notificationServerCandidate,
  saveNotificationServerOverride,
} from '../server-settings'

function fixture(): SecretStore {
  const secrets = new Map<string, string>()
  return {
    get: (key) => secrets.get(key) ?? null,
    set: (key, value) => { secrets.set(key, value) },
    forget: (key) => { secrets.delete(key) },
  }
}

const compatible = () => Response.json({service: 'notify', status: 'ok'})
const fakeFetch = (send: (input: string, init?: RequestInit) => Response): typeof fetch =>
  (async (input: string, init?: RequestInit) => send(input, init)) as typeof fetch

test('accepts HTTPS Notify URLs without embedded secrets and treats blank as reset', () => {
  expect(notificationServerCandidate('  https://services.example/hm/api/notify/  ')).toBe('https://services.example/hm/api/notify')
  expect(notificationServerCandidate('  ')).toBeNull()
  expect(() => notificationServerCandidate('http://services.example')).toThrow('Use an https:// server URL.')
  for (const input of ['no-address', 'https://name:pass@services.example', 'https://services.example/?token=secret', 'https://services.example/unrelated']) {
    expect(() => notificationServerCandidate(input)).toThrow()
  }
})

test('checks the unsigned health leaf without cookies, redirect following, or an envelope', async () => {
  let count = 0
  const request = fakeFetch((url, init) => {
    count++
    expect(url).toBe('https://services.example/hm/api/notify/health')
    expect(init).toMatchObject({credentials: 'omit', redirect: 'error', exactTimeout: 15000})
    expect(init?.body).toBeUndefined()
    expect(init?.headers).toBeUndefined()
    return compatible()
  })
  expect(await checkNotificationServer('https://services.example', request)).toBe('https://services.example')
  expect(await checkNotificationServer('https://services.example/hm/api/notify', request)).toBe('https://services.example/hm/api/notify')
  expect(await checkNotificationServer(' ', request)).toBeNull()
  expect(count).toBe(2)
  const mounted = fakeFetch((url) => {
    expect(url).toBe('https://services.example/community/hm/api/notify/health')
    return compatible()
  })
  expect(await checkNotificationServer('https://services.example/community/hm/api/notify', mounted)).toBe(
    'https://services.example/community/hm/api/notify',
  )
})

test('reports incompatible deployments separately from a retryable connection failure', async () => {
  await expect(checkNotificationServer('https://services.example', fakeFetch(() => Response.json({status: 'ok'})))).rejects.toThrow('not a notification service')
  await expect(checkNotificationServer('https://services.example', fakeFetch(() => { throw new Error('timed out') }))).rejects.toThrow('try again')
  expect(await checkNotificationServer('https://services.example', fakeFetch(compatible))).toBe('https://services.example')
})

test('persists only the selected identity override and clearing restores its unspecified default', () => {
  const store = fixture()
  saveNotificationServerOverride(store, 'first', 'https://one.example/')
  saveNotificationServerOverride(store, 'second', 'https://two.example/')
  expect(getNotificationServerOverride({...store}, 'first')).toBe('https://one.example')
  expect(getNotificationServerOverride({...store}, 'second')).toBe('https://two.example')
  saveNotificationServerOverride(store, 'first', null)
  expect(getNotificationServerOverride(store, 'first')).toBeNull()
  expect(getNotificationServerOverride(store, 'second')).toBe('https://two.example')
})

test('does not erase settings on unreadable storage or a failed write', () => {
  const store = fixture()
  saveNotificationServerOverride(store, 'first', 'https://one.example')
  const failingStore = {...store, set() { throw new Error('cannot write') }}
  expect(() => saveNotificationServerOverride(failingStore, 'first', null)).toThrow('Could not save')
  expect(getNotificationServerOverride(store, 'first')).toBe('https://one.example')
  store.set(NOTIFICATION_SERVER_SETTINGS, 'corrupt')
  expect(() => saveNotificationServerOverride(store, 'first', null)).toThrow('could not be read')
  expect(store.get(NOTIFICATION_SERVER_SETTINGS)).toBe('corrupt')
})
