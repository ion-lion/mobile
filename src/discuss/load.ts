// pkg:discuss — network: ListComments per document (deduped within a visit; failures never kept),
// comment lookups (`Resource hm://author/tsid`), and publishing a signed comment (`POST /api/PublishBlobs`, DAG-CBOR).
import {api, ConnectivityError, SeedError} from '../read/client'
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
  rowOf,
  summarize,
  targetIdJson,
  threadRows,
  docHref,
  commentMarkdown,
  timeMs,
  threadHref,
  type Authors,
  type CommentRow,
  type Discussion,
  type RawComment,
  type ThreadPage,
} from './logic'

export type Listing = {comments: RawComment[]; authors: Authors}

const base = (server: string) => server.replace(/\/+$/, '')

type ReadCache = {
  lists: Map<string, Listing>
  pending: Map<string, Promise<Listing>>
  comments: Map<string, RawComment>
  titles: Map<string, string>
}

// A refresh or post replaces the cache, so work holding an old cache can finish
// but can never populate a newer one. Visits also have completely separate caches.
export class DiscussionReads {
  private seen = -1
  private cache!: ReadCache

  constructor(readonly server: string) {}

  get data(): ReadCache {
    const generation = generations.get(base(this.server)) ?? 0
    if (this.seen !== generation) {
      this.seen = generation
      this.cache = {lists: new Map(), pending: new Map(), comments: new Map(), titles: new Map()}
    }
    return this.cache
  }
}

const generations = new Map<string, number>()
// Retain the placement, never the body, of deletions witnessed by this app.
// Bound the overlay; deep links can recover evicted entries from the gateway.
const observedDeletes = new Map<string, {server: string; placement: RawComment}>()
const placementKey = (server: string, id: string) => JSON.stringify([base(server), id])
function asTombstone(c: RawComment): RawComment {
  return {
    id: c.id, version: '', author: c.author, targetAccount: c.targetAccount, targetPath: c.targetPath,
    targetVersion: c.targetVersion, replyParent: c.replyParent, threadRoot: c.threadRoot,
    createTime: c.createTime, visibility: c.visibility, deleted: true, content: [],
  }
}
function observeDelete(server: string, c: RawComment) {
  observedDeletes.set(placementKey(server, c.id), {server: base(server), placement: asTombstone(c)})
  if (observedDeletes.size > 128) observedDeletes.delete(observedDeletes.keys().next().value!)
  forget(server)
}
const defaultReads = new Map<string, DiscussionReads>()
function readsFor(server: string): DiscussionReads {
  let reads = defaultReads.get(base(server))
  if (!reads) defaultReads.set(base(server), reads = new DiscussionReads(server))
  return reads
}

/** Invalidate this server after a successful publish. */
export function forget(server: string, _ref?: string) {
  const origin = base(server)
  generations.set(origin, (generations.get(origin) ?? 0) + 1)
}

function message(e: unknown): string {
  return e instanceof SeedError ? e.message : `Couldn't load the discussion.`
}

async function listing(server: string, ref: string, cache: ReadCache): Promise<Listing> {
  const hit = cache.lists.get(ref)
  if (hit) return hit
  const running = cache.pending.get(ref)
  if (running) return running
  const {uid, path} = parseRef(ref)
  const p = (async () => {
    const res = await api(base(server), 'ListComments', {targetId: targetIdJson(uid, path)})
    if (!Array.isArray(res?.comments) || res.error) throw new SeedError('The comment list is unavailable.')
    const result: Listing = {
      comments: await completeListing(server, ref, res.comments, cache),
      authors: res?.authors && typeof res.authors === 'object' ? res.authors : {},
    }
    for (const c of result.comments) cache.comments.set(c.id, c)
    cache.lists.set(ref, result)
    return result
  })()
  cache.pending.set(ref, p)
  try {
    return await p
  } finally {
    cache.pending.delete(ref)
  }
}

export function listComments(server: string, ref: string): Promise<Listing> {
  return listing(server, ref, readsFor(server).data)
}

/** Normalize what a route or a doc carries (`uid`, `uid/a/b`, maybe URL-encoded) to a plain ref. */
export function normRef(target: string): string {
  const {uid, path} = parseRef(target)
  return refOf(uid, path)
}

export async function loadDiscussions(server: string, targets: string[], reads = readsFor(server)): Promise<Discussion[]> {
  if (!server) return []
  const cache = reads.data
  const uniq = [...new Set(targets.filter((t) => t !== ''))]
  return Promise.all(
    uniq.map(async (target) => {
      const ref = normRef(target)
      try {
        const {comments, authors} = await listing(server, ref, cache)
        return summarize(target, ref, comments, authors, server)
      } catch (e) {
        const {uid, path} = parseRef(ref)
        return {server, key: target, uid, path: path.join('/'), ref, count: 0, error: message(e), threads: []}
      }
    }),
  )
}

function commentRef(c: RawComment): string {
  return refOf(c.targetAccount, pathSegments(c.targetPath))
}

async function fetchComment(server: string, id: string, cache?: ReadCache): Promise<RawComment> {
  const known = observedDeletes.get(placementKey(server, id))?.placement
  const hit = known ?? cache?.comments.get(id)
  if (hit) return hit
  const res = await api(base(server), 'Resource', {id: hmUrl(id)})
  if (res?.type === 'comment' && !res.error && res.comment?.id === id && isPublic(res.comment)) {
    cache?.comments.set(id, res.comment)
    return res.comment
  }
  if (res?.type === 'tombstone' || res?.type === 'not-found') {
    // A not-found alone is ambiguous. A readable matching version is needed for placement.
    const prior = (await readVersions(server, id).catch(() => [])).find(c => c.targetAccount && c.author === id.split('/')[0] && isPublic(c))
    if (prior) {
      const placement = asTombstone(prior)
      cache?.comments.set(id, placement)
      return placement
    }
  }
  throw new SeedError('This comment is unavailable.')
}

async function completeListing(server: string, ref: string, listed: RawComment[], cache: ReadCache): Promise<RawComment[]> {
  const rows = new Map(listed.filter(c => commentRef(c) === ref).map(c => [c.id, c]))
  for (const {server: origin, placement} of observedDeletes.values()) {
    if (origin === base(server) && commentRef(placement) === ref) rows.set(placement.id, placement)
  }
  const pending = new Set<string>()
  const queueParents = (c: RawComment) => {
    for (const id of [c.threadRoot, c.replyParent]) if (id && !rows.has(id)) pending.add(id)
  }
  for (const c of rows.values()) if (isPublic(c)) queueParents(c)
  // Cap archive fan-out for anomalous listings; direct links still recover their own placement.
  for (let i = 0; i < 24 && pending.size; i++) {
    const id = pending.values().next().value!
    pending.delete(id)
    if (rows.has(id)) continue
    const c = await fetchComment(server, id, cache).catch(() => null)
    if (c?.deleted && commentRef(c) === ref) {
      rows.set(id, c)
      queueParents(c)
    }
  }
  return [...rows.values()]
}

async function docTitle(server: string, ref: string, cache: ReadCache): Promise<string> {
  const hit = cache.titles.get(ref)
  if (hit !== undefined) return hit
  const res = await api(base(server), 'ResourceMetadata', {id: hmUrl(ref)})
  // ResourceMetadata can encode a failed document lookup as a successful envelope with metadata: null.
  if (res?.error || !res?.metadata || typeof res.metadata !== 'object' || Array.isArray(res.metadata)) {
    throw new SeedError('The document is unavailable.')
  }
  const name = String(res?.metadata?.name ?? '').trim()
  const {path} = parseRef(ref)
  const title = name || path[path.length - 1] || 'Document'
  cache.titles.set(ref, title)
  return title
}

export async function loadThread(server: string, id: string, reads = readsFor(server)): Promise<ThreadPage> {
  const cache = reads.data
  try {
    const c = await fetchComment(server, id, cache)
    const ref = commentRef(c)
    const rootId = c.threadRoot || c.id
    const [{comments, authors}, title] = await Promise.all([
      listing(server, ref, cache),
      docTitle(server, ref, cache).catch(() => 'Document'),
    ])
    const direct = comments.some(row => row.id === c.id) ? comments : [...comments, c]
    let rows = threadRows(rootId, direct, authors, base(server))
    if (rows.length === 0) {
      // The listing may lag a fresh comment: show what we can look up directly.
      const root = rootId === c.id ? c : await fetchComment(server, rootId, cache)
      rows = threadRows(rootId, [root, ...(root.id === c.id ? [] : [c])], authors, base(server))
    }
    return {server, id, ref, targetUrl: hmUrl(ref), docTitle: title, docHref: docHref(ref), error: '', offline: false, comments: rows}
  } catch (e) {
    return threadError(server, id, e)
  }
}

function threadError(server: string, id: string, e: unknown): ThreadPage {
  return {server, id, ref: '', targetUrl: '', docTitle: '', docHref: '', error: message(e), offline: false, comments: []}
}

// Absence here means a transport failure, never an HTTP or application-level refusal.
async function unlessDisconnected<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read
  } catch (e) {
    if (e instanceof ConnectivityError) return null
    throw e
  }
}

/** A listed root has two independent authorities: the exact Resource and its target's list.
 * Check both even if one is unreachable. Never use a listed comment to satisfy the Resource read.
 */
export async function loadListedThread(
  server: string,
  ref: string,
  id: string,
  reads: DiscussionReads,
  previous?: () => CommentRow[],
): Promise<ThreadPage> {
  const cache = reads.data
  try {
    const [comment, fresh, title] = await Promise.all([
      unlessDisconnected(fetchComment(server, id)),
      unlessDisconnected(listing(server, ref, cache)),
      unlessDisconnected(docTitle(server, ref, cache)),
    ])
    if (comment && (commentRef(comment) !== ref || comment.threadRoot)) throw new SeedError('This thread is unavailable.')
    const offline = !comment || !fresh
    if (offline && !previous) throw new ConnectivityError()

    let rows: CommentRow[]
    if (fresh) {
      // A successful listing supersedes every old row (including replies that disappeared).
      if (!fresh.comments.some(c => c.id === id && !c.threadRoot && isPublic(c))) {
        throw new SeedError('This thread is unavailable.')
      }
      rows = threadRows(id, fresh.comments, fresh.authors, server)
    } else {
      rows = previous!()
      if (comment) {
        const root = rows[0]!
        const live = rowOf(comment, {}, server, 0, root.replies)
        rows = [live.author === root.author ? {...live, name: root.name, avatar: root.avatar} : live, ...rows.slice(1)]
      }
    }
    return {server, ref, id, targetUrl: hmUrl(ref), docHref: docHref(ref), docTitle: title ?? '', error: '', offline, comments: rows}
  } catch (e) {
    return threadError(server, id, e)
  }
}

export async function loadThreads(server: string, ids: string[], reads = readsFor(server)): Promise<ThreadPage[]> {
  if (!server) return []
  return Promise.all(
    [...new Set(ids.filter((i) => i.includes('/')))].map((id) => loadThread(server, decodeURIComponent(id), reads)),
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
    const r = await fetch(`${base(server)}/api/PublishBlobs`, {
      method: 'POST',
      redirect: 'error', // Never forward a signed body to a different destination.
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
      return {
        ok: false,
        error: `The server refused the comment (${r.status})${detail ? `: ${detail}` : '.'}`,
        value: '',
      }
    }
    const id = await commentRecordIdFromBlob(input.blobs[0]!.data)
    forget(server)
    return {ok: true, error: '', value: threadHref(id)}
  } catch (e) {
    return {
      ok: false,
      error: e instanceof SeedError ? e.message : `Couldn't post: ${(e as any)?.message ?? e}`,
      value: '',
    }
  }
}

const DELETED = 'Comment deleted'

async function fetchLiveRevision(server: string, id: string): Promise<RawComment> {
  const res = await api(base(server), 'Resource', {id: hmUrl(id)})
  if (res?.type === 'tombstone' || (res?.type === 'not-found' && readsFor(server).data.comments.get(id)?.deleted)) {
    const cached = readsFor(server).data.comments.get(id)
    if (cached && !cached.deleted && isPublic(cached)) observeDelete(server, cached)
    throw new SeedError(DELETED)
  }
  if (res?.type !== 'comment' || res.error || res.comment?.id !== id || !res.comment?.version || !isPublic(res.comment)) {
    throw new SeedError('This comment is unavailable.')
  }
  return res.comment
}

async function publishComment(server: string, input: HMPublishBlobsInput) {
  const r = await fetch(`${base(server)}/api/PublishBlobs`, {
    method: 'POST',
    redirect: 'error', // Never forward a signed body to a different destination.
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
  await fetchLiveRevision(server, id)
  const versions = await readVersions(server, id)
  // The winner may have changed while the archive was loading. Fail closed.
  await fetchLiveRevision(server, id)
  return versions
}

export async function loadCommentForEdit(server: string, id: string) {
  try {
    const c = await fetchLiveRevision(server, id)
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
    const c = await fetchLiveRevision(server, id)
    if (c.author !== account || !account) throw new SeedError('This comment is unavailable.')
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
    if (change.kind === 'delete') observeDelete(server, c)
    else forget(server)
    return {ok: true, error: '', value: id}
  } catch (e) {
    return {ok: false, error: `Couldn’t ${change.kind === 'edit' ? 'save' : 'delete'}: ${e instanceof Error ? e.message : e}`, value: ''}
  }
}
