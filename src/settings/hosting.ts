import type {Result} from '../../app.contract.d.ts'
import {
  advertisedHostingServer, checkHosting, normalizeHostingServer, publishHostingServer,
  startHosting, stopHosting, updateAppHosting,
} from './transport'

export const hostingTransport = {
  advertisedHostingServer, checkHosting, normalizeHostingServer, publishHostingServer,
  startHosting, stopHosting, updateAppHosting,
}
export type HostingTransport = typeof hostingTransport
export type HostingInfo = Result<'settingsLoad'>['hosting']
type Runtime = Parameters<typeof checkHosting>[0]
type HostServer = HostingInfo['servers'][number]
const PREFERENCE = 'seed-app-hosting-servers'
const MAX_REMEMBERED = 5

export const blankHosting = (): HostingInfo => ({state: '', reason: '', destination: '', servers: [], keys: []})

function remembered(store: Runtime['store'], normalize: typeof normalizeHostingServer): string[] {
  try {
    const raw = store.get(PREFERENCE)
    const saved: unknown = raw ? JSON.parse(raw) : null
    return Array.isArray(saved) ? [...new Set(saved.filter((value): value is string => (
      typeof value === 'string' && !!value && value === normalize(value)
    )))].slice(0, MAX_REMEMBERED) : []
  } catch {
    return []
  }
}

export function rememberHostingServer(store: Runtime['store'], normalize: typeof normalizeHostingServer, server: string, forget: boolean) {
  const saved = remembered(store, normalize).filter((value) => value !== server)
  store.set(PREFERENCE, JSON.stringify((forget ? saved : [server, ...saved]).slice(0, MAX_REMEMBERED)))
}

export async function inspectHosting(deps: HostingTransport, input: Omit<Runtime, 'destination'>, reader: string,
  named: string, namedInvalid: boolean): Promise<HostingInfo> {
  const saved = remembered(input.store, deps.normalizeHostingServer)
  let advertised = '', discoveryFailed = false
  try {
    advertised = await deps.advertisedHostingServer(reader, input.account)
  } catch {
    discoveryFailed = true
  }
  if (input.isCurrent?.() === false) return blankHosting()
  const destination = named || advertised
  const candidates = [...new Set([advertised, named, ...saved].filter(Boolean))]
  const results = await Promise.all(candidates.map(async (server): Promise<HostServer & {keys: string[]}> => {
    const forgettable = saved.includes(server) && server !== destination && server !== advertised
    try {
      const check = await deps.checkHosting({...input, destination: server})
      return {server, state: check.running ? 'running' : check.allowed ? 'ready' : 'refused',
        reason: check.reason, allowed: check.allowed, forgettable, keys: check.keys}
    } catch {
      return {server, state: 'unreachable', reason: '', allowed: false, forgettable, keys: []}
    }
  }))
  const current = results.find((result) => result.server === destination)
  const state = namedInvalid ? 'invalid' : current?.state === 'ready' ? 'stopped'
    : (current?.state ?? (discoveryFailed ? 'unverified' : 'stopped'))
  return {state, destination, reason: current?.reason ?? '', keys: current?.keys ?? [],
    servers: results.map(({keys: _keys, ...server}) => server)}
}
