// pkg:discuss — network: ListComments per document (deduped within a visit; failures never kept),
// comment lookups (`Resource hm://author/tsid`), and publishing a signed comment (`POST /api/PublishBlobs`, DAG-CBOR).
import {api, ConnectivityError, SeedError} from '../read/client'
import {hmUrl} from '../read/ids'
import {createComment, commentRecordIdFromBlob, principalFromEd25519} from '../crypto/index'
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
      comments: res.comments.filter((c: RawComment) => commentRef(c) === ref),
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
  const hit = cache?.comments.get(id)
  if (hit) return hit
  const res = await api(base(server), 'Resource', {id: hmUrl(id)})
  if (res?.type !== 'comment' || res.error || res.comment?.id !== id || !isPublic(res.comment)) {
    throw new SeedError('This comment is unavailable.')
  }
  cache?.comments.set(id, res.comment)
  return res.comment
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
    let rows = threadRows(rootId, comments, authors, base(server))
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
