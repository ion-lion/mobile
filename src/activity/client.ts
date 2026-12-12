import {createNotifyEnvelope, principalFromEd25519} from '../crypto'
import type {Signer} from '../identity'
import {parseSnapshot, type NotifyAction, type Snapshot} from './model'

/** Default notify deployment, also used for sites without explicit notify configuration. */
export const HOSTED_NOTIFY = 'https://hyper.media/hm/api/notify'

/** Normalize configuration at its boundary and migrate the retired service hosts. */
export function normalizeNotifyUrl(input: string | undefined | null): string | null {
  const text = input?.trim().replace(/\/+$/, '')
  if (!text) return null
  const url = new URL(text.includes('://') ? text : `https://${text}`)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Invalid notification server address.')
  if (url.hostname === 'notify.seed.hyper.media') return HOSTED_NOTIFY
  if (url.hostname === 'notify-dev.seed.hyper.media') return 'https://dev.hyper.media/hm/api/notify'
  return url.href.replace(/\/+$/, '')
}
/** Hosted notify and standalone notify have different endpoint paths. */
export function notifyEndpoint(base: string): string {
  const url = new URL(base)
  return url.pathname.endsWith('/hm/api/notify')
    ? `${url.origin}${url.pathname}/notifications`
    : `${url.origin}/hm/api/notifications`
}
async function jsonFetch(url: string, init: RequestInit = {}): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, {...init, exactTimeout: 15000} as RequestInit)
  } catch {
    throw new Error(`Notification server not responding (${new URL(url).host}).`)
  }
  let body: any
  try {
    body = await response.json()
  } catch {
    throw new Error('The notification server sent an unreadable response.')
  }
  if (!response.ok)
    throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${response.status}).`)
  return body
}
// About and Copy only read local state. Public config learned during regular app use
// can be shown while signed out or offline, without confusing one site with another.
const observedNotifyServices = new Map<string, string>()
const maxObservedSites = 8
export function cachedNotifyService(server: string): string | null {
  return observedNotifyServices.get(server) ?? null
}

type NotifyConfig = {notifyServiceUrl?: string; notifyServiceHost?: string}
function recordNotifyConfig(server: string, config: NotifyConfig): string {
  observedNotifyServices.delete(server)
  const url = normalizeNotifyUrl(config.notifyServiceUrl || config.notifyServiceHost) || HOSTED_NOTIFY
  // Keep only the origin in this diagnostics cache, never credentials, paths, or queries.
  observedNotifyServices.set(server, new URL(url).origin)
  if (observedNotifyServices.size > maxObservedSites) {
    const oldest = observedNotifyServices.keys().next()
    if (!oldest.done) observedNotifyServices.delete(oldest.value)
  }
  return url
}

export function observeNotifyConfig(server: string, config: NotifyConfig): void {
  try {
    recordNotifyConfig(server, config)
  } catch {
    // Malformed explicit configuration is unavailable, not the hosted default.
    // It does not make an otherwise readable site unavailable.
  }
}

/** Resolve service configuration from the selected site, without silently masking config fetch failures. */
export async function resolveNotifyUrl(server: string): Promise<string> {
  const config = (await jsonFetch(`${server}/hm/api/config`)) as NotifyConfig
  return recordNotifyConfig(server, config)
}
/** Signed reads/writes; time is captured by the calling Contract action, never by an ambient clock. */
export async function notificationRequest(
  base: string,
  signer: Signer,
  now: number,
  actions?: NotifyAction[],
): Promise<Snapshot> {
  const payload = actions
    ? {action: 'apply-notification-actions' as const, actions, limit: 400}
    : {action: 'get-notification-state' as const, limit: 400}
  const envelope = await createNotifyEnvelope(
    payload,
    {
      principal: principalFromEd25519(signer.publicKey),
      sign: async (bytes) => signer.sign(bytes),
    },
    now,
  )
  const body = await jsonFetch(notifyEndpoint(base), {
    method: 'POST',
    // Never forward signed identity requests to a redirect's destination.
    redirect: 'error',
    headers: {'Content-Type': 'application/cbor'},
    body: envelope.bytes as any,
  })
  const data = parseSnapshot(body)
  if (
    data.accountId !== signer.accountId ||
    data.config.accountId !== signer.accountId ||
    data.readState.accountId !== signer.accountId
  )
    throw new Error('The notification server returned another identity’s inbox.')
  return data
}
