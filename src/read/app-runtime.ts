// Runtime is separate from signed page data. The public app-run list needs no identity or credentials.
export type AppRuntimeArgs = [
  appRef: string,
  environmentUrl: string,
  missingPublicNames: string[],
  requiredPrivateNames: string[],
  epoch: number,
]
export type AppRuntime = {
  status: 'Running' | 'Not running' | 'Not reachable'
  server: string
  missingNames: string[]
}

const APPS_PATH = '/hm/api/apps'
const APP_ID = /^hm:\/\/z[1-9A-HJ-NP-Za-km-z]+(?:\/[^?#]+)?$/

function runtimeEndpoint(environmentUrl: string): URL | null {
  try {
    const url = new URL(environmentUrl)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
    const path = url.pathname.replace(/\/+$/, '')
    const base = path === '/agents' ? '' : path.replace(/\/hm\/api\/(?:apps|agents)$/, '')
    url.pathname = `${base}${APPS_PATH}`
    url.search = ''
    url.hash = ''
    return url
  } catch {
    return null
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export async function readAppRuntime([
  appRef,
  environmentUrl,
  missingPublicNames,
  requiredPrivateNames,
  _epoch,
]: AppRuntimeArgs): Promise<AppRuntime> {
  const endpoint = runtimeEndpoint(environmentUrl)
  const missing = new Set(missingPublicNames)
  const result = (status: AppRuntime['status']): AppRuntime => ({
    status,
    server: endpoint?.host ?? '',
    missingNames: [...missing],
  })
  // Match desktop packBaseId: the run list uses the unescaped, versionless HM id.
  const appId = appRef.startsWith('hm://') ? appRef : `hm://${appRef}`
  if (!APP_ID.test(appId)) return result('Not reachable')
  if (environmentUrl === '') return result('Not running') // caller confirmed there's no binding
  if (!endpoint) return result('Not reachable')

  try {
    const init: RequestInit & {exactTimeout: number} = {
      method: 'GET',
      headers: {Accept: 'application/json'},
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      exactTimeout: 8_000,
    }
    const response = await fetch(endpoint.href, init)
    if (response.status !== 200) return result('Not reachable')
    const apps = record(await response.json())?.apps
    if (!Array.isArray(apps)) return result('Not reachable')
    let match: Record<string, unknown> | null = null
    // This endpoint lists every running app (not agents). Absence is evidence only from a valid list.
    for (const entry of apps) {
      const run = record(entry)
      if (!run || typeof run.appId !== 'string' || !APP_ID.test(run.appId)) return result('Not reachable')
      if (run.appId !== appId) continue
      if (match) return result('Not reachable')
      match = run
    }
    if (!match) return result('Not running')

    const keys = match.privateConfigKeys
    if (Array.isArray(keys) && keys.every((key) => typeof key === 'string' && key.length > 0)) {
      const present = new Set(keys)
      for (const name of requiredPrivateNames) if (!present.has(name)) missing.add(name)
    }
    return result('Running')
  } catch {
    // Do not expose errors, response data, private keys, or URL details in the view.
    return result('Not reachable')
  }
}
