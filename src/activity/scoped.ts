import {api} from '../read/client'
import {parseSeedAddress} from '../read/address'

// Keep to deployed ListEvents type names; comment/Link returns 500 (comment/Embed works).
const kinds = {
  Comments: ['Comment'],
  Updates: ['Ref'],
  Citations: ['comment/Embed', 'doc/Embed', 'doc/Link', 'doc/Button', 'metadata/Link'],
}

export function activityFilterResource(address: string): string | null {
  const parsed = parseSeedAddress(address)
  if (parsed.kind !== 'seed' || parsed.source.kind !== 'account' || parsed.rawQuery !== null || parsed.fragment) return null
  const {target} = parsed
  if (target.kind !== 'view' || target.view.name !== 'activity' || target.version.kind !== 'latest') return null
  const space = target.view.args[0] === 'space' && target.path.length === 0
  if ((target.view.args.length && !space) || target.path.some(segment => segment.includes('*'))) return null
  return `hm://${[parsed.source.uid, ...target.path].join('/')}${space ? '*' : ''}`
}

function title(resource: any, fallback: string): string {
  return resource?.metadata?.name || resource?.name || fallback
}

function exactDoc(id: any): string {
  if (typeof id?.uid !== 'string' || !Array.isArray(id.path) || !id.path.every((p: unknown) => typeof p === 'string') || !id.version) return ''
  const fragment = id.blockRef ? `#${encodeURIComponent(id.blockRef)}` : ''
  const url = `hm://${[id.uid, ...id.path].map(encodeURIComponent).join('/')}?v=${encodeURIComponent(id.version)}${fragment}`
  const parsed = parseSeedAddress(url)
  return parsed.kind === 'seed' && ['publication', 'resource'].includes(parsed.target.kind) ? url : ''
}

function commentHref(id: any): string {
  const address = typeof id === 'string' ? id.replace(/^hm:\/\//, '') : `${id?.uid ?? ''}/${id?.path?.[0] ?? ''}`
  const parsed = parseSeedAddress(`hm://${address}`)
  if (parsed.kind !== 'seed' || parsed.source.kind !== 'account' || parsed.target.kind !== 'resource') return ''
  return `/c/${encodeURIComponent(parsed.source.uid)}/${encodeURIComponent(parsed.target.path[0]!)}`
}

function excerpt(blocks: any[]): string {
  const stack = (Array.isArray(blocks) ? blocks.slice(0, 16) : []).reverse()
  let text = ''
  for (let i = 0; i < 32 && stack.length && text.length < 150; i++) {
    const node = stack.pop()
    if (typeof node?.block?.text === 'string') text += ` ${node.block.text.slice(0, 151)}`
    if (Array.isArray(node?.children)) stack.push(...node.children.slice(0, 16).reverse())
  }
  text = text.trim().replace(/\s+/g, ' ')
  return text.length > 150 ? `${text.slice(0, 149)}…` : text
}

export function scopedRow(event: any, offset: number) {
  const stamp = new Date(event?.time).getTime()
  if (!Number.isFinite(stamp) || !event?.time || typeof event.id !== 'string' || !event.id) return null
  const date = new Date(stamp + offset * 60000)
  const day = date.toISOString().slice(0, 10)
  const time = date.toISOString().slice(11, 16)
  const actor = title(event.author, 'Someone')
  if (event.type === 'doc-update') {
    const address = exactDoc(event.docId)
    return address ? {id: `update:${event.id}`, day, time, actor, verb: 'published a new version of', title: title(event.document, 'Untitled document'), address, thread: '', excerpt: ''} : null
  }
  if (event.type === 'comment') {
    const thread = commentHref(event.commentId)
    return thread ? {id: `comment:${event.id}`, day, time, actor, verb: 'commented on', title: title(event.target, 'Untitled document'), address: '', thread, excerpt: excerpt(event.comment?.content)} : null
  }
  if (event.type === 'citation') {
    const source = event.source?.id
    const thread = event.citationType === 'c' ? commentHref(event.comment?.id || source) : ''
    const address = event.citationType === 'd' ? exactDoc(source) : ''
    return thread || address ? {id: `citation:${event.id}:${address || thread}:${event.target?.id?.id ?? ''}:${event.targetFragment ?? ''}`, day, time, actor, verb: 'cited', title: title(event.target, 'Untitled document'), address, thread, excerpt: ''} : null
  }
  return null
}

export async function loadScopedActivity(server: string, address: string, filter: string, cursor: string, offset: number, visit: string, generation: number, hint: string) {
  const empty = {visit, generation, cursor, title: hint, next: '', rows: [] as NonNullable<ReturnType<typeof scopedRow>>[], error: ''}
  const resource = activityFilterResource(address)
  const eventTypes = filter === 'All' ? Object.values(kinds).flat() : kinds[filter as keyof typeof kinds]
  try {
    if (!resource || !eventTypes) throw new Error('Unknown activity scope or filter')
    const [page, metadata] = await Promise.all([api(server, 'ListEvents', {
      filterResource: resource, filterEventType: eventTypes, order: 'claimed', pageSize: 15, pageToken: cursor || undefined,
    }), !cursor && !hint ? api(server, 'ResourceMetadata', {id: resource.replace(/\*$/, '')}).catch(() => null) : null])
    if (!Array.isArray(page?.events) || typeof page.nextPageToken !== 'string' || (cursor && page.nextPageToken === cursor)) throw new Error('Invalid activity page')
    const seen = new Set<string>()
    const rows = page.events.flatMap((event: any) => {
      const row = scopedRow(event, offset)
      if (!row || seen.has(row.id)) return []
      seen.add(row.id)
      return [row]
    })
    return {...empty, title: hint || title(metadata, ''), rows, next: page.nextPageToken}
  } catch {
    return {...empty, error: 'Error loading feed'}
  }
}
