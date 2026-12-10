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
function heads(v: unknown): string[] {
  if (typeof v !== 'string') return incomplete()
  const ids = v.split('.').map(key).sort()
  if (new Set(ids).size !== ids.length) return incomplete()
  return ids
}
async function read(site: string, name: string, params: Record<string, string>) {
  let r: Response
  try {
    r = await fetch(apiUrl(site, name, params), {method: 'GET', credentials: 'omit', redirect: 'error',
      headers: {Accept: 'application/json'}, exactTimeout: 15000} as RequestInit)
  } catch { throw new ConnectivityError() }
  if (!r.ok) throw new SeedError(`The server answered ${r.status}.`)
  return decodeEnvelope(await r.json())
}
export async function loadRevisionHistory(site: string, uid: string, path: string[], pin?: string) {
  const encoded = path.map(encodeURIComponent)
  const id = 'hm://' + [uid, ...encoded].join('/')
  const r = await read(site, 'Resource', {id: pin ? `${id}?v=${pin}` : id})
  const doc = r?.document
  if (r?.type !== 'document' || !doc || r.id?.id !== id || r.id.uid !== uid ||
      JSON.stringify(r.id.path ?? []) !== JSON.stringify(encoded) || doc.account !== uid ||
      doc.path !== (path.length ? '/' + path.join('/') : '')) throw new SeedError('The server did not return the requested document.')
  const tips = heads(doc.version)
  if (pin && (r.id.latest === true || heads(r.id.version).join('.') !== heads(pin).join('.') || tips.join('.') !== heads(pin).join('.'))) {
    throw new SeedError('The server did not return the requested document version.')
  }
  const genesis = key(doc.genesis)
  const index = await read(site, 'ListChanges', {targetId: `${id}?v=${pin ?? doc.version}`})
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
    rows.push({id: c.id, head: selected.has(k), author: c.author, date: c.createTime, message: c.message ?? ''})
  }
  return {version: doc.version as string, rows}
}
