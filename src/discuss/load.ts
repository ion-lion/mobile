// pkg:discuss — network: ListComments per document (cached per server+ref, in-flight deduped, failures never kept),
// comment lookups (`Resource hm://author/tsid`), and publishing a signed comment (`POST /api/PublishBlobs`, DAG-CBOR).
import {api, SeedError} from '../read/client'
import {hmUrl} from '../read/ids'
import {createComment, commentRecordIdFromBlob, principalFromEd25519, reviseComment, type HMPublishBlobsInput} from '../crypto/index'
import {encode as cborEncode} from '../crypto/cbor'
import {signerFor} from '../identity/index'
import {
  isPublic,
  pathSegments,
  paragraphContent,
  parseRef,
  refOf,
  replyVersions,
  summarize,
  targetIdJson,
  threadRows,
  docHref,
  commentMarkdown,
  timeMs,
  threadHref,
  type Authors,
  type Discussion,
  type RawComment,
  type ThreadPage,
} from './logic'

type Listing = {comments: RawComment[]; authors: Authors}

const listCache = new Map<string, Listing>()
const listInflight = new Map<string, Promise<Listing>>()
// Version-corroborated `not-found` placements are only valid for this refresh.
const inferredDeletions = new Set<string>()
// A listing cannot rediscover a deleted leaf. Retain only its placement, scoped to
// the discussion server, once a delete was published or an explicit tombstone seen.
const tombstones = new Map<string, RawComment | null>()
const titleCache = new Map<string, string>()
const generations = new Map<string, number>()

const base = (server: string) => server.replace(/\/+$/, '')
const key = (server: string, ref: string) => `${base(server)}|${ref}`
const generation = (server: string) => generations.get(base(server)) ?? 0

/** Drop a server's listings (pull to refresh) or one document's (after a post). */
export function forget(server: string, ref?: string) {
  generations.set(base(server), generation(server) + 1)
  const prefix = `${base(server)}|`
  for (const cache of [listCache, titleCache] as Map<string, unknown>[]) {
    for (const k of [...cache.keys()]) {
      if (ref === undefined ? k.startsWith(prefix) : k === key(server, ref)) cache.delete(k)
    }
  }
  // Detach pending listings; their generation prevents stale repopulation.
  for (const k of listInflight.keys()) if (k.startsWith(prefix)) listInflight.delete(k)
  for (const k of inferredDeletions) {
    const c = tombstones.get(k)
    if (k.startsWith(prefix) && (ref === undefined || (c && commentRef(c) === ref))) {
      inferredDeletions.delete(k)
      tombstones.delete(k)
    }
  }
}

function message(e: unknown): string {
  return e instanceof SeedError ? e.message : `Couldn't load the discussion.`
}

export async function listComments(server: string, ref: string): Promise<Listing> {
  const k = key(server, ref)
  const hit = listCache.get(k)
  if (hit) return hit
  const running = listInflight.get(k)
  if (running) return running
  const {uid, path} = parseRef(ref)
  const started = generation(server)
  const p = (async () => {
    const res = await api(base(server), 'ListComments', {targetId: targetIdJson(uid, path)})
    const listing: Listing = {
      comments: await completeRows(server, ref, Array.isArray(res?.comments) ? res.comments : []),
      authors: res?.authors && typeof res.authors === 'object' ? res.authors : {},
    }
    if (generation(server) === started) listCache.set(k, listing)
    return listing
  })()
  listInflight.set(k, p)
  try {
    return await p
  } finally {
    if (listInflight.get(k) === p) listInflight.delete(k)
  }
}

/** Normalize what a route or a doc carries (`uid`, `uid/a/b`, maybe URL-encoded) to a plain ref. */
export function normRef(target: string): string {
  const {uid, path} = parseRef(target)
  return refOf(uid, path)
}

export async function loadDiscussions(server: string, targets: string[]): Promise<Discussion[]> {
  const uniq = [...new Set(targets.filter((t) => t !== ''))]
  return Promise.all(
    uniq.map(async (target) => {
      const ref = normRef(target)
      try {
        const {comments, authors} = await listComments(server, ref)
        return summarize(target, ref, comments, authors, base(server))
      } catch (e) {
        const {uid, path} = parseRef(ref)
        return {key: target, uid, path: path.join('/'), ref, count: 0, error: message(e), threads: []}
      }
    }),
  )
}

const commentRef = (c: RawComment) => refOf(c.targetAccount, pathSegments(c.targetPath))
const unavailable = () => new SeedError('This comment is unavailable.')
const DELETED = 'Comment deleted'

// Never retain a historical body (or pass its version off as the current version).
function tombstone(c: RawComment): RawComment {
  return {
    id: c.id, author: c.author, targetAccount: c.targetAccount, targetPath: c.targetPath,
    targetVersion: c.targetVersion, threadRoot: c.threadRoot, replyParent: c.replyParent,
    createTime: c.createTime, visibility: c.visibility, deleted: true, version: '', content: [],
  }
}

function rememberDeleted(server: string, id: string, placement?: RawComment, inferred = false) {
  const k = key(server, id)
  if (!inferred) inferredDeletions.delete(k)
  if (tombstones.get(k)) return
  if (inferred && !tombstones.has(k)) inferredDeletions.add(k)
  const prefix = `${base(server)}|`
  // Discard stale excerpts even when a listing for this ID was cached before a refresh.
  for (const [doc, listing] of listCache) {
    if (!doc.startsWith(prefix)) continue
    const stale = listing.comments.find((c) => c.id === id)
    if (stale) {
      placement ??= stale
      listCache.delete(doc)
    }
  }
  tombstones.set(k, placement ? tombstone(placement) : null)
  if (placement) listCache.delete(key(server, commentRef(placement)))
}

async function fetchComment(server: string, id: string, requireLive = false): Promise<RawComment> {
  const k = key(server, id)
  const known = tombstones.get(k)
  if (!requireLive && known) return known
  const started = generation(server)
  const res = await api(base(server), 'Resource', {id: hmUrl(id)})
  if (res?.type === 'tombstone') rememberDeleted(server, id)
  if (requireLive && tombstones.has(k)) throw new SeedError(DELETED)
  const saved = tombstones.get(k)
  if (saved) return saved
  if (!tombstones.has(k) && res?.type === 'comment' && res.comment?.id === id && res.comment.version) return res.comment
  // c336474 maps the daemon's NotFound for a deleted comment winner to `not-found`.
  // A miss alone isn't a deletion. Require a matching readable pre-delete version
  // for placement and never remember this ambiguous response across refreshes.
  if (tombstones.has(k) || res?.type === 'not-found') {
    let previous: RawComment | undefined
    try {
      previous = (await readVersions(server, id)).find((c) => !!c.targetAccount && c.author === id.split('/')[0])
    } catch { /* missing archive or denied access: no placement to display */ }
    if (previous) {
      if (generation(server) === started) rememberDeleted(server, id, previous, !tombstones.has(k))
      if (requireLive) throw new SeedError(DELETED)
      return tombstone(previous)
    }
  }
  throw unavailable()
}

function overlayDeleted(server: string, ref: string, rows: Map<string, RawComment>) {
  const prefix = `${base(server)}|`
  for (const [k, known] of tombstones) {
    if (!k.startsWith(prefix)) continue
    const id = k.slice(prefix.length)
    const listed = rows.get(id)
    if (!known && listed) rememberDeleted(server, id, listed)
    const c = tombstones.get(k)
    if (c && commentRef(c) === ref) rows.set(id, c)
    else rows.delete(id)
  }
}

// ListComments skips tombstones. Follow only gaps, including consecutive missing
// ancestors; lookup failures must not erase unrelated threads or promote a miss to a deletion.
async function completeRows(server: string, ref: string, listed: RawComment[]) {
  const rows = new Map(listed.map((c) => [c.id, c]))
  overlayDeleted(server, ref, rows)
  const attempted = new Set<string>()
  for (const c of rows.values()) {
    if (!isPublic(c)) continue
    for (const id of [c.threadRoot, c.replyParent]) {
      if (!id || rows.has(id) || attempted.has(id)) continue
      attempted.add(id)
      try {
        const parent = await fetchComment(server, id)
        if (commentRef(parent) === ref && isPublic(parent)) rows.set(id, parent)
      } catch { /* leave unresolved replies attached to the root when possible */ }
    }
  }
  overlayDeleted(server, ref, rows)
  return [...rows.values()]
}

async function docTitle(server: string, ref: string): Promise<string> {
  const k = key(server, ref)
  const hit = titleCache.get(k)
  if (hit !== undefined) return hit
  const started = generation(server)
  try {
    const res = await api(base(server), 'ResourceMetadata', {id: hmUrl(ref)})
    const name = String(res?.metadata?.name ?? '').trim()
    const {path} = parseRef(ref)
    const title = name || path[path.length - 1] || 'Document'
    if (generation(server) === started) titleCache.set(k, title)
    return title
  } catch {
    return 'Document'
  }
}

export async function loadThread(server: string, id: string): Promise<ThreadPage> {
  try {
    const c = await fetchComment(server, id)
    const ref = refOf(c.targetAccount, pathSegments(c.targetPath))
    const rootId = c.threadRoot || c.id
    const [{comments, authors}, title] = await Promise.all([listComments(server, ref), docTitle(server, ref)])
    // A fresh direct lookup can be absent from (or newer than) a cached listing.
    // Keep the listing's children/siblings rather than replacing the whole thread.
    const byId = new Map(comments.map((item) => [item.id, item]))
    const missing = !byId.has(id)
    byId.set(id, c)
    overlayDeleted(server, ref, byId)
    const records = missing ? await completeRows(server, ref, [...byId.values()]) : [...byId.values()]
    const rows = threadRows(rootId, records, authors, base(server))
    return {id, ref, targetUrl: hmUrl(ref), docTitle: title, docHref: docHref(ref), error: '', comments: rows}
  } catch (e) {
    return {id, ref: '', targetUrl: '', docTitle: '', docHref: '', error: message(e), comments: []}
  }
}

export async function loadThreads(server: string, ids: string[]): Promise<ThreadPage[]> {
  return Promise.all(
    [...new Set(ids.filter((i) => i.includes('/')))].map((id) => loadThread(server, decodeURIComponent(id))),
  )
}

export type PostReply = {ok: boolean; error: string; value: string}

/** Sign and publish a one-paragraph comment on `ref`, replying to `parentId` when given. */
export async function postComment(
  store: any,
  server: string,
  account: string,
  target: string,
  parentId: string,
  text: string,
  nowMs: number,
): Promise<PostReply> {
  const body = text.trim()
  if (!body) return {ok: false, error: 'Write something first.', value: ''}
  if (!account) return {ok: false, error: 'Create an identity to reply.', value: ''}
  const ref = normRef(target)
  const {uid, path} = parseRef(ref)
  if (!uid) return {ok: false, error: 'No document to comment on.', value: ''}
  try {
    const s = signerFor(store, account)
    if (!s) return {ok: false, error: 'This identity’s key is not on this device.', value: ''}
    const res = await api(base(server), 'Resource', {id: hmUrl(ref)})
    const version = res?.type === 'document' ? String(res.document?.version ?? '') : ''
    if (!version) return {ok: false, error: 'The document could not be loaded to comment on.', value: ''}
    const parent = parentId ? await fetchComment(server, parentId) : null
    if (parent && (parent.targetAccount !== uid || pathSegments(parent.targetPath).join('/') !== path.join('/'))) {
      return {ok: false, error: 'The reply belongs to a different document. Open its thread to reply.', value: ''}
    }
    if (parent && (!parent.version || (parent.threadRoot && !parent.threadRootVersion))) {
      return {ok: false, error: 'The reply version is unavailable. Refresh the thread and try again.', value: ''}
    }
    const reply = parent ? replyVersions(parent) : {}
    const signer = {principal: principalFromEd25519(s.publicKey), sign: async (m: Uint8Array) => s.sign(m)}
    const input = await createComment(
      {
        timestampMs: Math.round(nowMs),
        docId: {uid, path},
        docVersion: version,
        content: paragraphContent(body) as any,
        ...reply,
      },
      signer,
    )
    await publishComment(server, input)
    const id = await commentRecordIdFromBlob(input.blobs[0]!.data)
    forget(server, ref)
    return {ok: true, error: '', value: threadHref(id)}
  } catch (e) {
    return {
      ok: false,
      error: e instanceof SeedError ? e.message : `Couldn't post: ${(e as any)?.message ?? e}`,
      value: '',
    }
  }
}

async function publishComment(server: string, input: HMPublishBlobsInput) {
  const r = await fetch(`${base(server)}/api/PublishBlobs`, {
    method: 'POST',
    exactTimeout: 15000,
    headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
    body: cborEncode({blobs: input.blobs.map((b) => (b.cid ? {cid: b.cid, data: b.data} : {data: b.data}))}) as any,
  } as RequestInit)
  if (!r.ok) {
    let detail = ''
    try {
      const j = await r.json()
      detail = String(j?.error ?? j?.json?.error ?? '')
    } catch {}
    throw new SeedError(`The server refused the comment (${r.status})${detail ? `: ${detail}` : '.'}`)
  }
}

// Internal archive read: a successful response is NOT evidence that the comment is live.
async function readVersions(server: string, id: string): Promise<RawComment[]> {
  const response = await api(base(server), 'ListCommentVersions', {id})
  if (!Array.isArray(response?.versions)) throw new SeedError('Could not load edit history')
  return response.versions.filter((item: RawComment) => item?.id === id && Array.isArray(item.content))
}

export async function listCommentVersions(server: string, id: string): Promise<RawComment[]> {
  await fetchComment(server, id, true)
  const versions = await readVersions(server, id)
  // The winner may have changed while the archive was loading. Fail closed.
  await fetchComment(server, id, true)
  return versions
}

export async function loadCommentForEdit(server: string, id: string) {
  try {
    const c = await fetchComment(server, id, true)
    const text = editableCommentText(c)
    if (text === null) throw new SeedError('This comment contains content this editor cannot change safely.')
    return {id, version: c.version, text, error: ''}
  } catch (e) {
    return {id, version: '', text: '', error: message(e)}
  }
}

export async function loadCommentHistory(server: string, id: string) {
  try {
    const versions = await listCommentVersions(server, id)
    return {id, error: '', versions: versions.map((c) => ({id: c.version, md: commentMarkdown(c.content, server), at: timeMs(c.updateTime ?? c.createTime)}))}
  } catch (e) {
    return {id, error: e instanceof SeedError && e.message === DELETED ? DELETED : 'Could not load edit history', versions: []}
  }
}

export function editableCommentText(c: RawComment): string | null {
  if (!Array.isArray(c.content) || c.content.length !== 1) return null
  const node = c.content[0]
  const b = node?.block
  if (node?.children?.length || b?.type !== 'Paragraph' || !b.id || typeof b.text !== 'string' || b.annotations?.length || b.link) return null
  return b.text
}

/** Always read the current record from its discussion server before signing, not from the listing cache. */
export async function changeComment(
  store: any,
  server: string,
  id: string,
  expectedVersion: string,
  change: {kind: 'edit'; text: string} | {kind: 'delete'},
  nowMs: number,
): Promise<PostReply> {
  try {
    const account = id.split('/')[0] ?? ''
    const c = await fetchComment(server, id, true)
    if (c.author !== account || !account) throw unavailable()
    if (!expectedVersion || c.version !== expectedVersion) throw new SeedError('This comment changed. Review the latest version before trying again.')
    if (!c.targetVersion) throw new SeedError('The original document version is unavailable.')
    const path = pathSegments(c.targetPath)
    const common = {
      commentId: id, docId: {uid: c.targetAccount, path}, docVersion: c.targetVersion,
      timestampMs: Math.round(nowMs), visibility: String(c.visibility ?? '').toUpperCase() === 'PRIVATE' ? 'Private' as const : '' as const,
    }
    let edit = null
    if (change.kind === 'edit') {
      const oldText = editableCommentText(c)
      if (oldText === null) throw new SeedError('This comment contains content this editor cannot change safely.')
      if (!change.text.trim()) throw new SeedError('Write something first.')
      if (change.text === oldText) throw new SeedError('Change the text before saving.')
      if ((c.replyParent && !c.replyParentVersion) || (c.threadRoot && !c.threadRootVersion)) {
        throw new SeedError('The reply version is unavailable. Refresh the thread and try again.')
      }
      const block = c.content[0]!.block
      edit = {
        kind: 'edit' as const,
        content: [{block: {type: 'Paragraph' as const, id: block.id, text: change.text, attributes: block.attributes}}],
        replyParentVersion: c.replyParentVersion, threadRootVersion: c.threadRootVersion,
      }
    }
    // Look up the original key after the network read, so key removal while loading fails closed.
    const s = signerFor(store, account)
    if (!s) throw new SeedError('The original identity’s key is not on this device.')
    const input = await reviseComment(edit ? {...common, ...edit} : {...common, kind: 'delete'}, {
      principal: principalFromEd25519(s.publicKey), sign: async (m: Uint8Array) => s.sign(m),
    })
    await publishComment(server, input)
    if (change.kind === 'delete') rememberDeleted(server, id, c)
    forget(server, refOf(c.targetAccount, path))
    return {ok: true, error: '', value: id}
  } catch (e) {
    return {ok: false, error: `Couldn’t ${change.kind === 'edit' ? 'save' : 'delete'}: ${e instanceof Error ? e.message : e}`, value: ''}
  }
}
