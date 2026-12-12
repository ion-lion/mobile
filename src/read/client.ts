// pkg:read — a thin read-only Seed API client: `GET {server}/api/{Key}?…` → superjson envelope `{json, meta}`.
import {encode} from '../crypto/cbor'
import {decodeEnvelope} from './superjson'

export class SeedError extends Error {
  constructor(message: string) {
    super(message)
  }
}

// No HTTP response was received. Status errors and unreadable bodies are not offline reads.
export class ConnectivityError extends SeedError {
  constructor() {
    super(`Couldn't reach the server.`)
  }
}

const TIMEOUT = 15000

async function getJson(url: string, body?: Uint8Array, isolated = false): Promise<any> {
  let res: Response
  try {
    res = await fetch(url, {
      headers: {Accept: 'application/json', ...(body ? {'Content-Type': 'application/cbor'} : {})},
      ...(body ? {method: 'POST', body} : {}),
      ...(isolated ? {credentials: 'omit', redirect: 'error'} : {}),
      exactTimeout: TIMEOUT,
    } as any)
  } catch {
    throw new ConnectivityError()
  }
  if (!res.ok) throw new SeedError(`The server answered ${res.status}.`)
  try {
    return await res.json()
  } catch {
    throw new SeedError('The server sent something unreadable.')
  }
}

export function apiUrl(server: string, key: string, params: Record<string, unknown>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    q.set(k, typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v))
  }
  const qs = q.toString()
  return `${server.replace(/\/+$/, '')}/api/${key}${qs ? `?${qs}` : ''}`
}

export async function api(server: string, key: string, params: Record<string, unknown>): Promise<any> {
  return unpack(await getJson(apiUrl(server, key, params)))
}

// Do not follow redirects or send credentials when the request contains typed search words.
export async function searchAnonymously(server: string, query: string): Promise<any> {
  return unpack(await getJson(apiUrl(server, 'Search', {query}), undefined, true))
}

// QueryDocuments is a public, read-only API that takes CBOR in a POST.
export async function queryDocuments(server: string, params: Record<string, unknown>): Promise<any> {
  return unpack(await getJson(apiUrl(server, 'QueryDocuments', {}), encode(params)))
}

function unpack(body: unknown): any {
  try {
    return decodeEnvelope(body as any)
  } catch {
    throw new SeedError('The server sent something unreadable.')
  }
}

export async function siteConfig(server: string): Promise<{registeredAccountUid?: string}> {
  return getJson(`${server.replace(/\/+$/, '')}/hm/api/config`)
}
