// Read only. A visit is a caller-owned request token; no shared cache or active identity.
import {CID} from 'multiformats/cid'
import {parseSeedAddress} from './address'
import {apiUrl} from './client'
import {decodeEnvelope} from './superjson'
import {targetIdJson} from '../discuss/logic'

type Row = {cid: string; title: string; subtitle: string; json: string; deps: string[]; version: string}
type Result = {visit: number; error: string; unavailable: boolean; json: string; cids: string[]; rows: Row[]}
type Entry = Record<string, any>

function fail(message: string): never {
  throw new Error(message)
}
function key(cid: unknown): string {
  if (typeof cid !== 'string') return ''
  try {
    return CID.parse(cid).toString()
  } catch {
    return ''
  }
}
function heads(version: string): string[] {
  const ids = version.split('.').map(key)
  if (ids.includes('') || new Set(ids).size !== ids.length) fail('Invalid inspected version.')
  return ids.sort()
}
function sameVersion(a: string, b: unknown) {
  return typeof b === 'string' && heads(a).join('.') === heads(b).join('.')
}
function pretty(value: unknown): string {
  return JSON.stringify(
    value,
    (_, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? Array.from(v) : v),
    2,
  )
}
// Includes DAG-JSON links, ipfs:// links, embedded HM version queries and multi-head versions.
function links(json: string) {
  const found = new Set<string>()
  for (const token of json.match(/[a-zA-Z0-9]+/g) ?? []) {
    if (/^(?:[bkz]|Qm)/.test(token) && token.length >= 4 && key(token)) found.add(token)
  }
  return [...found]
}
function entries(value: unknown): Entry[] {
  if (!Array.isArray(value) || value.some((v) => !v || typeof v !== 'object' || Array.isArray(v)))
    fail('The server sent an unreadable collection.')
  return value
}
function row(item: Entry, title = '', subtitle = '', version = '', cid = '', deps: string[] = []): Row {
  if ([title, subtitle, version, cid].some((s) => typeof s !== 'string')) fail('Invalid inspector row.')
  return {title, subtitle, version, cid: key(cid) ? cid : '', deps, json: pretty(item)}
}

function inspectTarget(kind: string, input: string, version: string) {
  // /c/author/tsid is the native thread route; /:comments/author/tsid is a document permalink.
  const parsed = parseSeedAddress(kind === 'comment' && input.startsWith('/c/') ? 'hm://' + input.slice(3) : input)
  if (
    parsed.kind !== 'seed' ||
    parsed.source.kind !== 'account' ||
    parsed.fragment ||
    parsed.query.some((q) => q.key !== 'v')
  )
    fail('Invalid inspector target.')
  const t = parsed.target
  const pin = t.version.kind === 'pinned' ? t.version.value : ''
  if (pin && version && !sameVersion(pin, version)) fail('Conflicting inspected versions.')
  version = version || pin
  if (version) heads(version)
  let uid = parsed.source.uid,
    path = t.path
  let parent: {account: string; path: string} | undefined
  if (kind === 'comment') {
    if (version && version.includes('.')) fail('Invalid comment version.')
    if (t.kind === 'record') {
      parent = {account: uid, path: path.length ? '/' + path.join('/') : ''}
      uid = t.record.author
      path = [t.record.tsid]
    } else if (t.kind !== 'resource') fail('Expected a signed comment ID.')
  } else {
    if (
      !['document', 'profile'].includes(kind) ||
      !['publication', 'resource'].includes(t.kind) ||
      (kind === 'profile' && path.length)
    )
      fail('Expected a document or profile home.')
    if (!version) fail('The inspected document version is missing.')
  }
  const id = targetIdJson(uid, path).id as string
  return {uid, path, parent, id, version, pinned: version ? `${id}?v=${version}` : id}
}

async function read(server: string, name: string, params: Record<string, unknown>) {
  const res = await fetch(apiUrl(server, name, params), {
    method: 'GET',
    headers: {Accept: 'application/json'},
    redirect: 'error',
    credentials: 'omit',
    exactTimeout: 15000,
  } as RequestInit)
  if (!res.ok) fail(`The server answered ${res.status}.`)
  return decodeEnvelope(await res.json())
}

type Target = ReturnType<typeof inspectTarget>
async function exact(server: string, kind: string, t: Target): Promise<Entry> {
  const r = await read(server, 'Resource', {id: t.pinned})
  const expected = kind === 'comment' ? 'comment' : 'document'
  const body = r?.[expected],
    path = t.path.length ? '/' + t.path.join('/') : ''
  if (
    r?.type !== expected ||
    !body ||
    r.id?.id !== t.id ||
    r.id.uid !== t.uid ||
    // unpackHmId keeps escaped path segments on the envelope, unlike the decoded document path.
    JSON.stringify(r.id.path ?? []) !== JSON.stringify(t.path.map(encodeURIComponent)) ||
    (t.version && (!sameVersion(t.version, r.id.version) || r.id.latest === true))
  )
    fail('The server did not return the requested resource.')
  if (expected === 'comment') {
    if (
      body.id !== `${t.uid}/${t.path[0]}` ||
      !key(body.version) ||
      (t.parent && (body.targetAccount !== t.parent.account || (body.targetPath ?? '') !== t.parent.path))
    )
      fail('The server did not return the requested comment.')
  } else if (body.account !== t.uid || body.path !== path) fail('The document address does not match.')
  if (t.version && !sameVersion(t.version, body.version)) fail('The requested revision is unavailable.')
  return body
}

// ListChanges ignores the pin, can follow a republish and has no public page cursor.
// Walk *only* dependencies of the verified heads. Never expose partial or latest history.
function history(changes: Entry[], document: Entry) {
  const byId = new Map<string, Entry>()
  const incomplete = () => fail('The server did not return a complete history for this version.')
  for (const c of changes) {
    const id = key(c.id)
    if (!id || byId.has(id)) incomplete()
    byId.set(id, c)
  }
  const done = new Set<string>(),
    visiting = new Set<string>()
  const stack = heads(document.version).map((id) => ({id, exit: false}))
  while (stack.length) {
    const {id, exit} = stack.pop()!
    if (exit) {
      visiting.delete(id)
      done.add(id)
      continue
    }
    if (done.has(id)) continue
    const c = byId.get(id)
    if (!c || visiting.has(id) || !Array.isArray(c.deps)) return incomplete()
    if (!c.deps.length && document.genesis && key(document.genesis) !== id) incomplete()
    visiting.add(id)
    stack.push({id, exit: true})
    for (const dep of c.deps) stack.push({id: key(dep), exit: false})
  }
  return changes.filter((c) => done.has(key(c.id)))
}

function replyComments(items: Entry[], id: string) {
  const children = new Map<string, string[]>()
  for (const c of items) {
    const list = children.get(c.replyParent) ?? []
    list.push(c.id)
    children.set(c.replyParent, list)
  }
  const descendants = new Set([id]),
    queue = [id]
  while (queue.length)
    for (const child of children.get(queue.pop()!) ?? []) {
      if (!descendants.has(child)) {
        descendants.add(child)
        queue.push(child)
      }
    }
  return items.filter((c) => c.id !== id && descendants.has(c.id))
}
function commentRows(items: Entry[]) {
  return items.map((c) => row(c, c.id, c.author, c.version, c.version))
}

export async function loadInspect(
  server: string,
  kind: string,
  target: string,
  version: string,
  tab: string,
  visit: number,
): Promise<Result> {
  const empty: Result = {visit, error: '', unavailable: false, json: '', cids: [], rows: []}
  try {
    const url = new URL(server)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      fail('Expected a Seed server origin.')
    server = url.origin
    if (kind === 'object') {
      if (!key(target)) fail('Invalid CID.')
      const res = await read(server, 'GetCID', {cid: target})
      if (res?.value === undefined) fail('Missing DAG-JSON.')
      const json = pretty(res.value)
      return {...empty, json, cids: links(json)}
    }
    const t = inspectTarget(kind, target, version)
    const comment = kind === 'comment'
    const tabs = comment
      ? ['Document', 'Comments', 'Citations']
      : [
          'Document',
          'Changes',
          'Graph',
          'Comments',
          'Citations',
          'Children',
          'Capabilities',
          'Contacts',
          ...(!t.path.length ? ['Authored'] : []),
        ]
    if (!tabs.includes(tab)) return {...empty, unavailable: true}
    const body = await exact(server, kind, t)
    if (tab === 'Document') {
      const json = pretty(body)
      return {...empty, json, cids: links(json)}
    }
    let rows: Row[]
    // Other than history, these are current address/account indexes, not point-in-time snapshots.
    switch (tab) {
      case 'Changes':
      case 'Graph': {
        const res = await read(server, 'ListChanges', {targetId: t.pinned})
        const tips = new Set(heads(body.version))
        rows = history(entries(res?.changes), body).map((c) =>
          row(
            c,
            tips.has(key(c.id)) ? `Inspected head · ${c.id}` : c.id,
            [c.author, c.createTime].filter(Boolean).join(' · '),
            c.id,
            c.id,
            c.deps,
          ),
        )
        break
      }
      case 'Comments': {
        const uid = comment ? body.targetAccount : t.uid
        const path = comment ? (body.targetPath ?? '').split('/').filter(Boolean) : t.path
        if (!uid) fail('Missing comment target.')
        const res = await read(server, 'ListComments', {targetId: targetIdJson(uid, path)})
        const comments = entries(res?.comments)
        rows = commentRows(comment ? replyComments(comments, body.id) : comments)
        break
      }
      case 'Citations': {
        const res = await read(server, 'ListCitations', {targetId: t.id})
        rows = entries(res?.citations).map((c) => row(c, c.source, c.targetFragment, '', c.sourceBlob?.cid))
        break
      }
      case 'Children': {
        const path = body.path
        const res = await read(server, 'Query', {includes: [{space: t.uid, path, mode: 'Children'}]})
        rows = entries(res?.results).map((d) => row(d, d.metadata?.name || d.id.id, d.id.id, d.version, d.version))
        break
      }
      case 'Authored': {
        const res = await read(server, 'ListCommentsByAuthor', {authorId: targetIdJson(t.uid, [])})
        rows = commentRows(entries(res?.comments))
        break
      }
      case 'Contacts': {
        const res = await read(server, 'AccountContacts', {__value: t.uid})
        rows = entries(res).map((c) => row(c, c.name || c.subject, c.subject, '', c.id))
        break
      }
      case 'Capabilities': {
        const res = await read(server, 'ListCapabilities', {targetId: t.id})
        rows = entries(res?.capabilities).map((c) =>
          row(c, c.delegate || c.id, [c.role, c.path || '/', c.label].filter(Boolean).join(' · '), '', c.id),
        )
        break
      }
      default:
        return {...empty, unavailable: true}
    }
    const cids = new Set<string>()
    for (const r of rows) for (const cid of links(r.json)) cids.add(cid)
    return {...empty, rows, cids: [...cids]}
  } catch (e) {
    return {
      ...empty,
      error:
        kind === 'object' ? "Couldn't load this object." : e instanceof Error ? e.message : "Couldn't load this tab.",
    }
  }
}
