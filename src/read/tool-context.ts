import {api} from './client'
import {docHref, hmUrl, parseRef, refFromUrl} from './ids'
import type {HMBlockNode} from './markdown'

const TYPES = {
  app: 'hm://hyper.media/app',
  agent: 'hm://hyper.media/agent',
  tool: 'hm://hyper.media/tool',
}

function directLinks(doc: {content?: HMBlockNode[]}, id: string) {
  const ref = refFromUrl(id)
  if (!ref) return []
  return [...new Set((doc.content ?? []).flatMap(({block}) => {
    if (block.type !== 'Embed' || !block.id || !block.link) return []
    const child = refFromUrl(block.link)
    return child?.startsWith(`${ref}/`) && !child.slice(ref.length + 1).includes('/') ? [child] : []
  }))]
}

/** Read only the host's signed membership. Directory children alone don't count. */
export async function loadToolContext(server: string, id: string, kind: string) {
  const empty = {verified: false, tools: [] as {id: string; name: string; href: string; ref: string}[], standalone: false}
  if (!server || !id.startsWith('hm://')) return empty
  const ref = refFromUrl(id)
  if (!ref || hmUrl(ref) !== id) return empty
  if (kind === 'space') return {...empty, verified: true}
  const {uid, path} = parseRef(ref)
  if (kind === 'tool') {
    if (!path.length) return {...empty, standalone: true}
    const parent = hmUrl([uid, ...path.slice(0, -1)].join('/'))
    const r = await api(server, 'Resource', {id: parent})
    if (r?.type === 'not-found') return {...empty, standalone: true}
    if (r?.type !== 'document' || !r.document) return empty
    const type = r.document.metadata?.type
    return {...empty, standalone: (type !== TYPES.app && type !== TYPES.agent) || !directLinks(r.document, parent).includes(ref)}
  }
  if (kind !== 'app' && kind !== 'agent') return empty
  const r = await api(server, 'Resource', {id})
  if (r?.type !== 'document' || r.document?.metadata?.type !== TYPES[kind]) return empty
  const refs = directLinks(r.document, id)
  if (!refs.length) return {...empty, verified: true}
  const results = await api(server, 'Query', {includes: [{space: uid, path: path.length ? `/${path.join('/')}` : '', mode: 'Children'}]})
  const names = new Map<string, string>()
  for (const row of results?.results ?? []) {
    if (row.id?.uid !== uid || !Array.isArray(row.id.path) || row.metadata?.type !== TYPES.tool ||
        (row.visibility === 2 || row.visibility === 'PRIVATE' || row.visibility === 'RESOURCE_VISIBILITY_PRIVATE')) continue
    names.set([uid, ...row.id.path].join('/'), typeof row.metadata.name === 'string' ? row.metadata.name : 'Tool')
  }
  return {...empty, verified: true, tools: refs.flatMap(child => {
    const name = names.get(child)
    const ref = `@read:${server}|${hmUrl(child)}`
    return name === undefined ? [] : [{id: child, name, href: docHref(ref), ref}]
  })}
}
