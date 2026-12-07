// pkg:discuss — network: ListComments per document (cached per server+ref, in-flight deduped, failures never kept),
// comment lookups (`Resource hm://author/tsid`), and publishing a signed comment (`POST /api/PublishBlobs`, DAG-CBOR).
import {base32} from 'multiformats/bases/base32'
import {CID} from 'multiformats/cid'
import {api, SeedError} from '../read/client'
import {hmUrl, linkTarget} from '../read/ids'
import type {HMBlockNode} from '../read/markdown'
import {createComment, commentRecordIdFromBlob, principalFromEd25519, type QuotingTarget} from '../crypto/index'
import {encode as cborEncode} from '../crypto/cbor'
import {signerFor} from '../identity/index'
import {
  emptyQuote,
  findQuoteBlock,
  isPublic,
  pathSegments,
  paragraphContent,
  parseQuoteUrl,
  parseRef,
  quoteText,
  refOf,
  replyVersions,
  splitCommentQuote,
  summarize,
  targetIdJson,
  threadRows,
  docHref,
  threadHref,
  type Authors,
  type DiscussQuote,
  type Discussion,
  type QuoteAnchor,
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

const invalidQuote = 'Choose a paragraph from an exact document version to comment on.'
const unavailableQuote = 'The quoted document version is unavailable.'

function quoteDocUrl(ref: string, version: string) {
  return hmUrl(ref) + (version ? `?v=${encodeURIComponent(version)}` : '')
}

// Compare head identities, not daemon serialization order or CID base.
function sameQuoteVersion(expected: string, actual: string): boolean {
  if (expected === actual) return true
  const canonical = (v: string) => v.split('.').map((head) => CID.parse(head).toString(base32)).sort().join('.')
  try {
    return canonical(expected) === canonical(actual)
  } catch {
    return false
  }
}

async function quoteDocument(server: string, ref: string, version: string): Promise<HMBlockNode[]> {
  const res = await api(base(server), 'Resource', {id: quoteDocUrl(ref, version)})
  const doc = res?.document
  const {uid, path} = parseRef(ref)
  if (
    res?.type !== 'document' ||
    !Array.isArray(doc?.content) ||
    typeof doc.version !== 'string' || !doc.version ||
    (doc.account !== undefined && doc.account !== uid) ||
    (doc.path !== undefined && doc.path !== (path.length ? `/${path.join('/')}` : '')) ||
    (version && !sameQuoteVersion(version, doc.version))
  ) {
    throw new SeedError(version ? unavailableQuote : 'The current document is unavailable.')
  }
  return doc.content
}

async function exactQuote(server: string, anchor: QuoteAnchor): Promise<DiscussQuote> {
  const {ref, version, blockId, range} = anchor
  const quote = emptyQuote(true)
  if (!version) return {...quote, error: unavailableQuote}
  quote.versionHref = linkTarget(`${quoteDocUrl(ref, version)}#${blockId}`, server).replace(/^\/d\//, "/quote-reader/")
  try {
    const block = findQuoteBlock(await quoteDocument(server, ref, version), blockId)
    if (block?.type !== 'Paragraph' || typeof block.text !== 'string') {
      return {...quote, error: 'The quoted paragraph was not found in this document version.'}
    }
    const text = quoteText(block.text, range)
    return text ? {...quote, ...text} : {...quote, error: 'The quoted text range is not valid for this paragraph.'}
  } catch (e) {
    return {...quote, error: e instanceof SeedError ? e.message : unavailableQuote}
  }
}

/** Exact compose preview: no request for the current document. */
export async function loadQuote(server: string, url: string): Promise<DiscussQuote> {
  if (!url) return emptyQuote()
  const anchor = parseQuoteUrl(url)
  return anchor ? exactQuote(server, anchor) : {...emptyQuote(true), error: invalidQuote}
}

async function threadQuote(server: string, anchor: QuoteAnchor): Promise<DiscussQuote> {
  const quote = await exactQuote(server, anchor)
  if (quote.error) return quote
  try {
    const current = await quoteDocument(server, anchor.ref, '')
    if (!findQuoteBlock(current, anchor.blockId)) return {...quote, missing: true}
    // The old offsets never travel to the current version, even if the block still exists.
    return {...quote, href: linkTarget(`${hmUrl(anchor.ref)}#${anchor.blockId}`, server).replace(/^\/d\//, "/quote-reader/")}
  } catch (e) {
    return {...quote, error: e instanceof SeedError ? e.message : 'The current document is unavailable.'}
  }
}

export async function loadThread(server: string, id: string): Promise<ThreadPage> {
  try {
    const c = await fetchComment(server, id)
    const ref = refOf(c.targetAccount, pathSegments(c.targetPath))
    const rootId = c.threadRoot || c.id
    const [{comments, authors}, title] = await Promise.all([listComments(server, ref), docTitle(server, ref)])
    let members = comments
    let root = comments.find((comment) => comment.id === rootId && isPublic(comment))
    if (!root) {
      // The listing may lag a fresh comment: show what we can look up directly.
      root = rootId === c.id ? c : await fetchComment(server, rootId)
      members = [root, ...(root.id === c.id ? [] : [c])]
    }
    let quote = emptyQuote()
    if (isPublic(root)) {
      const {anchor, body} = splitCommentQuote(root)
      if (anchor) {
        members = members.map((member) => member === root ? {...member, content: body} : member)
        quote = await threadQuote(server, anchor)
      }
    }
    const rows = threadRows(rootId, members, authors, base(server))
    return {id, ref, targetUrl: hmUrl(ref), docTitle: title, docHref: docHref(ref), error: '', comments: rows, quote}
  } catch (e) {
    return {id, ref: '', targetUrl: '', docTitle: '', docHref: '', error: message(e), comments: [], quote: emptyQuote()}
  }
}

export async function loadThreads(server: string, ids: string[]): Promise<ThreadPage[]> {
  return Promise.all(
    [...new Set(ids.filter((i) => i.includes('/')))].map((id) => loadThread(server, decodeURIComponent(id))),
  )
}

export type PostReply = {ok: boolean; error: string; value: string}

/** Sign and publish a one-paragraph comment, optionally a reply or a new anchored thread. */
export async function postComment(
  store: any,
  server: string,
  account: string,
  target: string,
  parentId: string,
  text: string,
  nowMs: number,
  quoteUrl = '',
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
    let version: string
    let quoting: QuotingTarget | undefined
    if (quoteUrl) {
      if (parentId) return {ok: false, error: 'A passage quote starts a new thread, not a reply.', value: ''}
      const anchor = parseQuoteUrl(quoteUrl)
      if (!anchor) return {ok: false, error: invalidQuote, value: ''}
      if (anchor.ref !== ref) return {ok: false, error: 'The quoted paragraph belongs to a different document.', value: ''}
      const quote = await exactQuote(server, anchor)
      if (quote.error) return {ok: false, error: quote.error, value: ''}
      version = anchor.version
      quoting = {blockId: anchor.blockId, range: anchor.range}
    } else {
      const res = await api(base(server), 'Resource', {id: hmUrl(ref)})
      version = res?.type === 'document' ? String(res.document?.version ?? '') : ''
      if (!version) return {ok: false, error: 'The document could not be loaded to comment on.', value: ''}
    }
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
        quoting,
        ...reply,
      },
      signer,
    )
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
      return {
        ok: false,
        error: `The server refused the comment (${r.status})${detail ? `: ${detail}` : '.'}`,
        value: '',
      }
    }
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
