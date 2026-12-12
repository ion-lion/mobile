import {api} from './client'
import {isUid} from './address'
import {mediaUrl, shortId} from './ids'

export const listError = "Couldn't load this list."
export type ProfileList = 'membership' | 'followers' | 'following'
type Edge = {account?: unknown; subject?: unknown; name?: unknown; subscribe?: {profile?: boolean; site?: boolean}}
type Row = {uid: string; title: string; secondary: string; avatar: string}
const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''

export function relationshipUids(edges: Edge[], uid: string, view: ProfileList): string[] {
  const ids = new Set<string>()
  for (const edge of edges) {
    if (!edge || typeof edge !== 'object') continue
    const incoming = view === 'followers'
    if ((incoming ? edge.subject : edge.account) !== uid) continue
    const other = text(incoming ? edge.account : edge.subject)
    if (!isUid(other)) continue
    const sub = edge.subscribe
    // Like desktop, an unflagged legacy record implies a follow. Public ListContacts also omits
    // subscription metadata for older name-only writes, so those cannot be distinguished from
    // legacy follows. An explicitly non-subscribing record does not count.
    const legacy = sub == null || (sub.profile === undefined && sub.site === undefined)
    if (view === 'membership' ? sub?.site === true : sub?.profile === true || legacy) ids.add(other)
  }
  return [...ids]
}

async function contacts(server: string, endpoint: 'AccountContacts' | 'SubjectContacts', id: string): Promise<Edge[]> {
  const rows: unknown = await api(server, endpoint, {__value: id})
  if (!Array.isArray(rows)) throw new Error(listError)
  return rows
}

export async function loadProfileList(server: string, uid: string, view: string, viewer: string, visit: string, epoch: number, viewerServer: string) {
  const result = {server, uid, view, viewer, visit, epoch, viewerServer, rows: [] as Row[], capped: false, error: ''}
  if (!uid || !server || (view !== 'membership' && view !== 'following' && view !== 'followers')) return result
  try {
    const edges = await contacts(server, view === 'followers' ? 'SubjectContacts' : 'AccountContacts', uid)
    // These gateway methods return the first ListContacts page without its cursor.
    result.capped = edges.length >= 100
    const ids = relationshipUids(edges, uid, view)
    const labels = new Map<string, string>()
    if (ids.length && view !== 'membership' && viewer && viewerServer) {
      // A profile link can select the public gateway, never the viewer's label source.
      const reuse = server === viewerServer && viewer === uid && view === 'following'
      const named = reuse ? edges : await contacts(viewerServer, 'AccountContacts', viewer).catch(() => [])
      for (const edge of named) {
        if (!edge || edge.account !== viewer) continue
        const subject = text(edge.subject), name = text(edge.name)
        if (name && !labels.has(subject)) labels.set(subject, name)
      }
    }
    // Keep rows navigable when individual account metadata is absent or unavailable.
    for (let i = 0; i < ids.length; i += 6) {
      result.rows.push(...await Promise.all(ids.slice(i, i + 6).map(async (other) => {
        const account = await api(server, 'Account', {id: other}).catch(() => null)
        const short = shortId(other)
        const title = labels.get(other) || text(account?.metadata?.name) || short
        const count = account?.metadata?.documentCount
        const secondary = view === 'membership'
          ? Number.isSafeInteger(count) && count >= 0 ? `${count} ${count === 1 ? 'document' : 'documents'}` : ''
          : title === short ? '' : short
        return {uid: other, title, secondary, avatar: mediaUrl(server, text(account?.metadata?.icon), 'S')}
      })))
    }
    return result
  } catch {
    return {...result, error: listError}
  }
}
