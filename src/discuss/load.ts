// pkg:discuss — network: ListComments per document (cached per server+ref, in-flight deduped, failures never kept),
// comment lookups (`Resource hm://author/tsid`), and publishing a signed comment (`POST /api/PublishBlobs`, DAG-CBOR).
import {CID} from 'multiformats/cid'
import {create as digest} from 'multiformats/hashes/digest'
import {api, SeedError} from '../read/client'
import {hmUrl} from '../read/ids'
import {createComment, commentRecordIdFromBlob, principalFromEd25519, type HMBlockNode} from '../crypto/index'
import {encode as cborEncode} from '../crypto/cbor'
import {sha256} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity/index'
import {
  pathSegments,
  paragraphContent,
  photoContent,
  parseRef,
  refOf,
  replyVersions,
  summarize,
  targetIdJson,
  threadRows,
  docHref,
  threadHref,
  type Authors,
  type CommentMention,
  type Discussion,
  type RawComment,
  type ThreadPage,
} from './logic'

type Listing = {comments: RawComment[]; authors: Authors}

const listCache = new Map<string, Listing>()
const listInflight = new Map<string, Promise<Listing>>()
const commentCache = new Map<string, RawComment>()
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
  // In-flight lookups may not yet reveal their target. Detach all of this server's
  // requests and comment records; their generation prevents stale repopulation.
  for (const cache of [listInflight, commentCache] as Map<string, unknown>[])
    for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k)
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
      comments: Array.isArray(res?.comments) ? res.comments : [],
      authors: res?.authors && typeof res.authors === 'object' ? res.authors : {},
    }
    if (generation(server) === started) {
      for (const c of listing.comments) commentCache.set(`${base(server)}|${c.id}`, c)
      listCache.set(k, listing)
    }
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

async function fetchComment(server: string, id: string): Promise<RawComment> {
  const k = `${base(server)}|${id}`
  const hit = commentCache.get(k)
  if (hit) return hit
  const started = generation(server)
  const res = await api(base(server), 'Resource', {id: hmUrl(id)})
  if (res?.type !== 'comment' || !res.comment) throw new SeedError('This comment is unavailable.')
  if (generation(server) === started) commentCache.set(k, res.comment)
  return res.comment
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
    // The listing may lag a fresh post, especially a reply whose root is already listed.
    const indexed = comments.some((comment) => comment.id === c.id) ? comments : [...comments, c]
    const available = indexed.some((comment) => comment.id === rootId)
      ? indexed
      : [await fetchComment(server, rootId), ...indexed]
    const rows = threadRows(rootId, available, authors, base(server))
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
export type CommentExtras = {mentions: CommentMention[]; photo: string}

type PickerStorage = {
  fs: {
    stat(path: string): Promise<{isFile: boolean; size: number}>
    readFile(path: string): Promise<ArrayBuffer | Uint8Array>
  }
}
type PostStore = Pick<SecretStore, 'get'> & {pickerStorage?: PickerStorage}

/** Exact provides secret and file stores separately to a data source. */
export function commentPostStore(store: PostStore, storage: PickerStorage): PostStore {
  return {get: (key) => store.get(key), pickerStorage: storage}
}

const MAX_PHOTO = 2_000_000
const CHUNK = 256 * 1024 // Desktop's UnixFS importer default, with raw leaves.
const refuse = (error: string): PostReply => ({ok: false, error, value: ''})

async function readPhoto(storage: PickerStorage | undefined, path: string): Promise<Uint8Array> {
  if (!storage || !/^app:\/tmp\/picked\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?$/.test(path)) {
    throw new SeedError('Choose a photo from the picker.')
  }
  const checkSize = (size: number) => {
    if (size > MAX_PHOTO) throw new SeedError('Choose a photo no larger than 2 MB.')
    if (!Number.isSafeInteger(size) || size < 12) throw new SeedError('This photo is empty or unreadable.')
  }
  let bytes: Uint8Array
  try {
    const stat = await storage.fs.stat(path)
    if (!stat.isFile) throw new SeedError('This photo is unavailable. Choose it again.')
    checkSize(stat.size)
    const raw = await storage.fs.readFile(path)
    bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  } catch (e) {
    if (e instanceof SeedError) throw e
    throw new SeedError('This photo is unavailable. Choose it again.')
  }
  checkSize(bytes.byteLength)
  const starts = (...prefix: number[]) => prefix.every((b, i) => bytes[i] === b)
  const at = (pos: number, word: string) => [...word].every((char, i) => bytes[pos + i] === char.charCodeAt(0))
  if (
    !(
      starts(0xff, 0xd8, 0xff) ||
      starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ||
      at(0, 'GIF87a') ||
      at(0, 'GIF89a') ||
      (at(0, 'RIFF') && at(8, 'WEBP'))
    )
  )
    throw new SeedError('Choose a JPEG, PNG, GIF, or WebP photo.')
  return bytes
}

function varint(n: number): number[] {
  const out: number[] = []
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80)
    n >>>= 7
  }
  out.push(n)
  return out
}
const pbBytes = (field: number, bytes: ArrayLike<number> & Iterable<number>) => [
  field * 8 + 2,
  ...varint(bytes.length),
  ...bytes,
]
const pbInt = (field: number, value: number) => [field * 8, ...varint(value)]
const blockCID = (codec: number, bytes: Uint8Array) => CID.createV1(codec, digest(0x12, sha256(bytes)))

/** At 2 MB UnixFS needs at most eight raw leaves and one flat DAG-PB File node. */
function photoBlobs(bytes: Uint8Array) {
  const blobs: {cid: string; data: Uint8Array}[] = []
  const links: number[] = []
  const file = [...pbInt(1, 2), ...pbInt(3, bytes.length)] // UnixFS Data: File, filesize
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    const data = bytes.subarray(offset, offset + CHUNK)
    const cid = blockCID(0x55, data)
    blobs.push({cid: String(cid), data})
    // DAG-PB canonical order: Links (Hash, empty Name, Tsize) before Data.
    links.push(...pbBytes(2, [...pbBytes(1, cid.bytes), ...pbBytes(2, []), ...pbInt(3, data.length)]))
    file.push(...pbInt(4, data.length)) // UnixFS blocksizes (unpacked)
  }
  if (blobs.length === 1) return {cid: blobs[0]!.cid, blobs}
  const data = new Uint8Array([...links, ...pbBytes(1, file)])
  const cid = String(blockCID(0x70, data))
  blobs.push({cid, data})
  return {cid, blobs}
}

type SignedPost = {id: string; body: Uint8Array}
const activePosts = new Map<string, Promise<PostReply>>()
const uncertainPosts = new Map<string, {signed: SignedPost; expires: number}>()
const RETRY_WINDOW = 10 * 60_000
const MAX_UNCERTAIN = 4

function rememberUncertain(key: string, signed: SignedPost, nowMs: number) {
  uncertainPosts.delete(key)
  uncertainPosts.set(key, {signed, expires: nowMs + RETRY_WINDOW})
  if (uncertainPosts.size > MAX_UNCERTAIN) uncertainPosts.delete(uncertainPosts.keys().next().value!)
}

async function sendComment(
  server: string,
  ref: string,
  key: string,
  signed: SignedPost,
  retry: boolean,
  nowMs: number,
): Promise<PostReply> {
  const success = () => {
    uncertainPosts.delete(key)
    forget(server, ref)
    return {ok: true, error: '', value: threadHref(signed.id)}
  }
  const confirmed = async () => {
    // Bypass the listing/cache: an ambiguous write may have arrived after either was read.
    try {
      const res = await api(server, 'Resource', {id: hmUrl(signed.id)})
      return res?.type === 'comment' && res.comment?.id === signed.id
    } catch {
      return false
    }
  }
  const uncertain = (error: string) => {
    rememberUncertain(key, signed, nowMs)
    return refuse(`${error} Retry without changing the comment to check or resend it.`)
  }
  if (retry && (await confirmed())) return success()
  let r: Response
  try {
    r = await fetch(`${server}/api/PublishBlobs`, {
      method: 'POST',
      exactTimeout: 15000,
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
      body: signed.body as any,
    } as RequestInit)
  } catch {
    return uncertain('The server did not confirm the comment.')
  }
  if (r.ok) return success()
  let detail = ''
  try {
    const j = await r.json()
    detail = String(j?.error ?? j?.json?.error ?? '')
  } catch {}
  const error = `The server refused the comment (${r.status})${detail ? `: ${detail}` : '.'}`
  if (retry || r.status >= 500 || r.status === 408 || r.status === 409) {
    if (await confirmed()) return success()
    return uncertain(error)
  }
  return refuse(error)
}

/** Sign and publish a desktop-compatible comment, with an optional selected photo. */
export async function postComment(
  store: PostStore,
  server: string,
  account: string,
  target: string,
  parentId: string,
  text: string,
  nowMs: number,
  {mentions = [], photo = ''}: CommentExtras = {mentions: [], photo: ''},
): Promise<PostReply> {
  const body = text.trim()
  if (!body && !photo) return refuse('Write something first.')
  if (!account) return refuse('Create an identity to reply.')
  const ref = normRef(target)
  const {uid, path} = parseRef(ref)
  if (!uid) return refuse('No document to comment on.')
  server = base(server)
  try {
    const s = signerFor(store, account)
    if (!s) return refuse('This identity’s key is not on this device.')
    const content = body ? paragraphContent(body, mentions) : []
    const image = photo ? photoBlobs(await readPhoto(store.pickerStorage, photo)) : null
    if (image) content.push(photoContent(image.cid))
    // Fingerprint signed content, not editor token IDs, local labels, the picked path, or retry time.
    const key = JSON.stringify([server, account, ref, parentId, content])
    const active = activePosts.get(key)
    if (active) return await active
    const post = async () => {
      for (const [id, entry] of uncertainPosts) if (entry.expires <= nowMs) uncertainPosts.delete(id)
      const pending = uncertainPosts.get(key)
      if (pending) return sendComment(server, ref, key, pending.signed, true, nowMs)
      const res = await api(server, 'Resource', {id: hmUrl(ref)})
      const version = res?.type === 'document' ? String(res.document?.version ?? '') : ''
      if (!version) return refuse('The document could not be loaded to comment on.')
      const parent = parentId ? await fetchComment(server, parentId) : null
      if (parent && (parent.targetAccount !== uid || pathSegments(parent.targetPath).join('/') !== path.join('/'))) {
        return refuse('The reply belongs to a different document. Open its thread to reply.')
      }
      if (parent && (!parent.version || (parent.threadRoot && !parent.threadRootVersion))) {
        return refuse('The reply version is unavailable. Refresh the thread and try again.')
      }
      const signer = {principal: principalFromEd25519(s.publicKey), sign: async (m: Uint8Array) => s.sign(m)}
      const input = await createComment(
        {
          timestampMs: Math.round(nowMs),
          docId: {uid, path},
          docVersion: version,
          content: content as HMBlockNode[],
          blobs: image?.blobs,
          ...(parent ? replyVersions(parent) : {}),
        },
        signer,
      )
      const id = await commentRecordIdFromBlob(input.blobs[0]!.data)
      return sendComment(server, ref, key, {id, body: cborEncode({blobs: input.blobs})}, false, nowMs)
    }
    const sending = post()
    activePosts.set(key, sending)
    try {
      return await sending
    } finally {
      activePosts.delete(key)
    }
  } catch (e) {
    return refuse(e instanceof SeedError ? e.message : `Couldn't post: ${(e as any)?.message ?? e}`)
  }
}
