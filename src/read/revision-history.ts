import {CID} from 'multiformats/cid'
import {apiUrl, ConnectivityError, SeedError} from './client'
import {decodeEnvelope} from './superjson'

// Same dependency walk as Inspector Changes. ListChanges is a current index, even with a pin.
// Treat it as a candidate set, not the answer: only verified heads and their ancestors appear.
export type RevisionRow = {id: string; head: boolean; author: string; date: string; message: string}
function incomplete(): never {
  throw new SeedError('The server did not return a complete history for this version.')
}
function key(id: unknown): string {
  if (typeof id !== 'string') return incomplete()
  try { return CID.parse(id).toString() } catch { return incomplete() }
}
function heads(v: unknown): string[] | null {
  if (typeof v !== 'string') return null
  try {
    const ids = v.split('.').map(key).sort()
    return new Set(ids).size === ids.length ? ids : null
  } catch {
    return null
  }
}
async function read(site: string, name: string, params: Record<string, string>) {
  let r: Response
  try {
    // The link selects the gateway. Never read history from a redirect target.
    r = await fetch(apiUrl(site, name, params), {method: 'GET', credentials: 'omit', redirect: 'manual',
      headers: {Accept: 'application/json'}, exactTimeout: 15000} as RequestInit)
  } catch { throw new ConnectivityError() }
  if (r.redirected || r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) {
    throw new SeedError('The selected server redirected the history request.')
  }
  if (!r.ok) throw new SeedError(`The server answered ${r.status}.`)
  try { return decodeEnvelope(await r.json()) }
  catch { throw new SeedError('The server sent something unreadable.') }
}
export async function loadRevisionHistory(site: string, uid: string, path: string[], pin: string) {
  const tips = heads(pin)
  if (!tips) throw new SeedError('This address does not name a valid document version.')
  const encoded = path.map(encodeURIComponent)
  const id = 'hm://' + [uid, ...encoded].join('/')
  const targetId = `${id}?v=${encodeURIComponent(pin)}`
  const r = await read(site, 'Resource', {id: targetId})
  if (r?.type === 'not-found' || r?.type === 'tombstone') {
    throw new SeedError('The requested document version is unavailable on this server.')
  }
  if (r?.type === 'redirect') throw new SeedError('The selected server redirected the requested document.')
  const doc = r?.document
  if (r?.type !== 'document' || !doc || r.id?.id !== id || r.id.uid !== uid ||
      JSON.stringify(r.id.path ?? []) !== JSON.stringify(encoded) || doc.account !== uid ||
      doc.path !== (path.length ? '/' + path.join('/') : '')) throw new SeedError('The server did not return the requested document.')
  if (r.id.latest === true || heads(r.id.version)?.join('.') !== tips.join('.') || heads(doc.version)?.join('.') !== tips.join('.')) {
    throw new SeedError('The server did not return the requested document version.')
  }
  const genesis = key(doc.genesis)
  const index = await read(site, 'ListChanges', {targetId})
  if (!Array.isArray(index?.changes)) return incomplete()
  const byId = new Map<string, Record<string, any>>()
  for (const c of index.changes) {
    const k = key(c?.id)
    if (byId.has(k)) return incomplete()
    byId.set(k, c)
  }
  const done = new Set<string>(), visiting = new Set<string>()
  const stack = tips.map(id => ({id, exit: false}))
  while (stack.length) {
    const {id, exit} = stack.pop()!
    if (exit) { visiting.delete(id); done.add(id); continue }
    if (done.has(id)) continue
    const c = byId.get(id)
    if (!c || visiting.has(id) || !Array.isArray(c.deps) || (c.deps.length === 0) !== (id === genesis)) return incomplete()
    visiting.add(id)
    stack.push({id, exit: true})
    for (const dep of c.deps) stack.push({id: key(dep), exit: false})
  }
  const selected = new Set(tips)
  const rows: RevisionRow[] = []
  for (const [k, c] of byId) if (done.has(k)) {
    if (typeof c.author !== 'string' || typeof c.createTime !== 'string' || (c.message != null && typeof c.message !== 'string')) return incomplete()
    rows.push({id: k, head: selected.has(k), author: c.author, date: c.createTime, message: c.message ?? ''})
  }
  return rows
}
