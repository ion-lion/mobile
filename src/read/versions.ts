import {api} from './client'
import {hmUrl, mediaUrl} from './ids'

export type ReadVersion = {refId: string; version: string; date: string; signer: string; name: string; icon: string}
export type ReadVersionsPage = {rows: ReadVersion[]; nextPageToken: string}

type ApiRequest = typeof api

/** Use the same paged Ref activity feed as desktop. Pass the resolved, unpinned hm:// document address. */
export async function loadDocumentVersions(
  server: string,
  targetId: string,
  pageToken = '',
  request: ApiRequest = api,
): Promise<ReadVersionsPage> {
  const page = await request(server, 'ListEvents', {
    filterResource: targetId,
    filterEventType: ['Ref'],
    pageSize: 20,
    pageToken: pageToken || undefined,
  })
  if (!Array.isArray(page?.events) || typeof page.nextPageToken !== 'string') {
    throw new Error('The server sent unreadable version history.')
  }
  const rows: ReadVersion[] = []
  for (const event of page.events) {
    const {id, docId, author, document, time} = event ?? {}
    // Moves, tombstones and references for a different address are not snapshots of this page.
    if (event?.type !== 'doc-update' || docId?.id !== targetId) continue
    if (typeof id !== 'string' || !id || typeof docId.version !== 'string' || !docId.version ||
        document?.version !== docId.version || typeof time !== 'string' || typeof author?.id?.uid !== 'string') {
      throw new Error('The server sent an unreadable document version.')
    }
    rows.push({
      refId: id,
      version: docId.version,
      date: time,
      signer: author.id.uid,
      name: typeof author.metadata?.name === 'string' ? author.metadata.name : '',
      icon: typeof author.metadata?.icon === 'string' ? author.metadata.icon : '',
    })
  }
  // A page may contain only non-snapshot events. Keep the server cursor in that case.
  return {rows, nextPageToken: page.nextPageToken}
}

/** Evidence that this exact signed publication was indexed at the write address.
 * A miss is inconclusive (the request or indexing might still be in flight). A hit does not
 * prove the result is still the head. Neither outcome should trigger a fresh write.
 */
export async function hasIndexedVersionRef(
  server: string,
  targetId: string,
  refId: string,
  version: string,
  request: ApiRequest = api,
): Promise<boolean> {
  if (!refId || !version) throw new Error('The restore publication is missing its signed identity.')
  const result = await request(server, 'ListRefs', {targetId})
  if (!Array.isArray(result?.refs)) throw new Error('The server sent unreadable publication history.')
  return result.refs.some((ref: any) => ref?.id === refId && ref.target?.version?.version === version)
}

/** Scope a cursor response to an open list, not just to its document. */
export async function loadVersionPage(server: string, ref: string, cursor: string, owner: string, request: ApiRequest = api) {
  try {
    const {rows, nextPageToken} = await loadDocumentVersions(server, hmUrl(ref), cursor, request)
    const seen = new Set<string>()
    return {
      owner, cursor, next: nextPageToken, error: false,
      rows: rows.flatMap((row) => {
        if (seen.has(row.version)) return []
        seen.add(row.version)
        return [{
          version: row.version,
          at: Date.parse(row.date) || 0,
          name: row.name.trim() || `${row.signer.slice(0, 8)}…${row.signer.slice(-4)}`,
          avatar: mediaUrl(server, row.icon, 'S'),
        }]
      }),
    }
  } catch {
    return {owner, cursor, next: '', error: true, rows: []}
  }
}
