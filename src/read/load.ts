// pkg:read — loaders behind the Read tab's resources. Module-level caches (per server + ref) keep every doc on the
// stack answered instantly when the stack changes, so going Back never flashes. Failures are never cached.

import {rowOf, type CommentRow, type RawComment} from '../discuss/logic'
import {
  canonicalBookmarkUrl,
  bookmarkRef,
  type Bookmark,
  type BookmarkCheck,
  type BookmarkSnapshot,
} from './bookmarks'
import {hmAddressOf, parseSeedAddress, planSeedRead, type Fragment, type ReadPlan, type Version} from './address'
import {api, queryDocuments, siteConfig} from './client'
import {selectedContact} from './contact-resource'
import {parseRevisionCid} from './revision-cid'
import {
  addressRouteOfRef,
  authorHref,
  blockRefFromUrl,
  directoryHref,
  docHref,
  hmUrl,
  mediaUrl,
  parseRef,
  refFromUrl,
  refOf,
  shortId,
  siteUrlParts,
} from './ids'
import {
  blocksToRows,
  hasQueryTargetingSelf,
  mentionLinks,
  plainText,
  referencedRefs,
  type DocBlock,
  type DocItem,
  type HMBlock,
  type HMBlockNode,
  type Pending,
  type Person,
} from './markdown'

export type {Person} from './markdown'
type PublicationKind = 'App' | 'Agent'
const noAttributes = {attributeMode: '', attributeRows: [] as {key: string; value: string}[]}
const noComment = {commentId: '', commentTarget: '', commentTargetHref: '', commentRows: [] as CommentRow[]}
const noToolCall = {toolId: '', callId: '', toolHref: ''}
const noAppSettings = {appId: '', appPinned: false, appSettings: false}
const noContact = {contactRows: [] as {key: string; value: string}[]}
export type DocPage = typeof noToolCall & typeof noComment & typeof noAttributes & typeof noContact & {
  publicationKind: PublicationKind | ''
  ref: string
  server: string
  uid: string
  path: string
  title: string
  summary: string
  icon: string
  error: string
  authors: Person[]
  date: string
  /** The same instant in ms (0: unknown), so the view can say "2 days ago" against its own clock. */
  at: number
  blocks: DocBlock[]
  children: DocItem[]
  dirHref: string
  bookmarkUrl: string
  version: string
  shareUrl: string
  shareAsUrl: boolean
  appId: string
  appPinned: boolean
  appSettings: boolean
  appPages: boolean
  unlistedPages: DocItem[]
  /** The site's name (its home document's name), for the thin site row above the page; "" when unknown. */
  siteName: string
  /** The site's icon URL (its home document's icon), '' for none. */
  siteIcon: string
  /**
   * The hm:// form of the exact address shown, with its version, view, block or range as written, even when it cannot be
   * bookmarked (an HTTP gateway link). Empty when the read was redirected to another document.
   */
  exactUrl: string
}
export type DirItem = {
  bookmarkUrl: string
  id: string
  href: string
  title: string
  kind: 'Document' | 'Collection' | PublicationKind
  depth: number
  path: string
}
export type DirPage = {uid: string; server: string; query: string; cursor: string; next: string; title: string; error: string; items: DirItem[]}
export type AuthorPage = {
  uid: string
  server: string
  name: string
  avatar: string
  shortId: string
  summary: string
  homeHref: string
  error: string
  docs: DocItem[]
}

// ─── dates ─────────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `{seconds, nanos}` | ISO string | ms → "Nov 9, 2026" (UTC, so it reads the same everywhere). */
export function formatDate(t: unknown): string {
  const ms = dateMs(t)
  if (!ms) return ''
  const d = new Date(ms)
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`
}

/** `{seconds, nanos}` | ISO string | ms → epoch ms, 0 when unknown. */
export function dateMs(t: unknown): number {
  let ms: number | null = null
  if (typeof t === 'string') ms = Date.parse(t)
  else if (t instanceof Date) ms = t.getTime()
  else if (typeof t === 'number') ms = t
  else if (t && typeof t === 'object' && 'seconds' in (t as any)) ms = Number((t as any).seconds) * 1000
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return 0
  return ms
}

// ─── bookmark change checks (independent of page/author caches) ────────────

function bookmarkSnapshot(ref: string, info: any): BookmarkSnapshot | null {
  const {uid, path} = parseRef(ref)
  const id = info?.id
  if (info?.type !== 'document' || info.redirectInfo || id?.uid !== uid || !Array.isArray(id.path)) return null
  if (path.length !== id.path.length || path.some((part, i) => part !== id.path[i])) return null
  const version = info.version
  const comments = info.activitySummary?.commentCount
  if (typeof version !== 'string' || !version.trim() || !Number.isSafeInteger(comments) || comments < 0) return null
  const t = info.activitySummary?.latestChangeTime
  // The API's proto Timestamp retains nanos, including across two edits in the same second.
  const nanos = t?.nanos ?? 0
  if (!Number.isInteger(nanos) || nanos < 0 || nanos >= 1e9) return null
  const baseMs = dateMs(t)
  if (!baseMs) return null
  const changeTime = baseMs + Math.floor(nanos / 1e6)
  return Number.isSafeInteger(changeTime) && changeTime > 0 ? {version, comments, changeTime} : null
}

/** Check latest indexed metadata once per document, preserving every exact saved URL in order. */
export async function loadBookmarkChanges(
  server: string,
  items: readonly Bookmark[],
  current: () => boolean = () => true,
): Promise<BookmarkCheck[]> {
  const rows: BookmarkCheck[] = []
  const groups = new Map<string, BookmarkCheck[]>()
  for (const item of items) {
    const ref = bookmarkRef(item)
    if (!ref) continue
    const row = {url: item.url, ok: false, version: '', comments: 0, changeTime: 0}
    rows.push(row)
    const group = groups.get(ref)
    if (group) group.push(row)
    else groups.set(ref, [row])
  }
  const jobs = groups.entries()
  async function worker() {
    while (current()) {
      const job = jobs.next()
      if (job.done) break
      const [ref, group] = job.value
      try {
        const info = await api(server, 'DocumentInfo', {id: hmUrl(ref)})
        const snapshot = bookmarkSnapshot(ref, info)
        if (current() && snapshot) for (const row of group) Object.assign(row, snapshot, {ok: true})
      } catch {
        // Only this document is unavailable. Never substitute an earlier successful check.
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(4, groups.size)}, worker))
  return current() ? rows : []
}

// ─── caches ────────────────────────────────────────────────────────────────

const docCache = new Map<string, DocPage>()
const inflight = new Map<string, Promise<DocPage>>()
const homeCache = new Map<string, string>()
const metaCache = new Map<string, {name: string; icon: string}>()
const generations = new Map<string, number>()
const generation = (server: string) => generations.get(server) ?? 0

/** Drop everything cached for a server (pull to refresh). */
export function forget(server: string) {
  generations.set(server, generation(server) + 1)
  for (const m of [docCache, metaCache, inflight] as Map<string, unknown>[])
    for (const k of [...m.keys()]) if (k.startsWith(server + '|')) m.delete(k)
  homeCache.delete(server)
}

export async function siteHomeUid(server: string): Promise<string> {
  const hit = homeCache.get(server)
  if (hit) return hit
  const started = generation(server)
  const cfg = await siteConfig(server)
  const uid = cfg?.registeredAccountUid
  if (!uid) throw new Error('This server has no registered site.')
  if (generation(server) === started) homeCache.set(server, uid)
  return uid
}

async function accountMeta(server: string, uid: string): Promise<{name: string; icon: string}> {
  const key = `${server}|acct:${uid}`
  const hit = metaCache.get(key)
  if (hit) return hit
  const started = generation(server)
  const a = await api(server, 'Account', {id: uid})
  const m = {name: String(a?.metadata?.name ?? ''), icon: mediaUrl(server, a?.metadata?.icon, 'S')}
  if (generation(server) === started) metaCache.set(key, m)
  return m
}

/** A site's name and icon: its home document's (an account's profile can be empty while its site has a name). */
async function siteMeta(server: string, uid: string): Promise<{name: string; icon: string}> {
  const key = `${server}|site:${uid}`
  const hit = metaCache.get(key)
  if (hit) return hit
  const started = generation(server)
  const m = await api(server, 'ResourceMetadata', {id: hmUrl(uid)})
  const site = {name: String(m?.metadata?.name ?? '').trim(), icon: mediaUrl(server, m?.metadata?.icon, 'S')}
  if (generation(server) === started) metaCache.set(key, site)
  return site
}

/** An account as a Person: its profile name (else short id) and avatar on `server`. */
export async function person(server: string, uid: string): Promise<Person> {
  const m = await accountMeta(server, uid).catch(() => ({name: '', icon: ''}))
  return {uid, name: m.name || shortId(uid), avatar: m.icon, href: authorHref(uid), shortId: shortId(uid)}
}

function publicationKind(type: unknown): PublicationKind | '' {
  if (type === 'hm://hyper.media/app') return 'App'
  if (type === 'hm://hyper.media/agent') return 'Agent'
  return ''
}

function titleOf(metadata: any, path: string[], uid: string): string {
  return String(metadata?.name || path[path.length - 1] || shortId(uid))
}

/** Names and icons by account uid, for a row's face pile. */
export type AccountNames = Record<string, {name: string; icon: string}>

/** An `HMDocumentInfo` (Query / QueryBlock result) → a row. `accounts` names its authors (QueryBlock's
 * `accountsMetadata`, or names already looked up); `comments` overrides the count (QueryBlock's
 * `interactionSummaries`), else the result's own `activitySummary.commentCount`. */
export function itemOf(server: string, info: any, accounts: AccountNames = {}, comments?: number): DocItem {
  const uid = String(info?.id?.uid ?? '')
  const path: string[] = Array.isArray(info?.path) ? info.path : info?.id?.path ?? []
  const ref = refOf(uid, path)
  const all = authorUids(info)
  return {
    id: ref,
    href: docHref(ref),
    title: titleOf(info?.metadata, path, uid),
    summary: String(info?.metadata?.summary ?? ''),
    date: formatDate(info?.updateTime),
    at: dateMs(info?.updateTime),
    image: mediaUrl(server, info?.metadata?.cover || info?.metadata?.icon || info?.firstImageInContent, 'M'),
    authors: all.slice(0, 3).map((a) => personOf(a, accounts[a])),
    moreAuthors: Math.max(0, all.length - 3),
    comments: Math.max(0, Number(comments ?? info?.activitySummary?.commentCount ?? 0) || 0),
  }
}

function authorUids(info: any): string[] {
  return Array.isArray(info?.authors) ? [...new Set<string>(info.authors.map(String))].filter(Boolean) : []
}

function personOf(uid: string, m?: {name: string; icon: string}): Person {
  return {uid, name: m?.name || shortId(uid), avatar: m?.icon ?? '', href: authorHref(uid), shortId: shortId(uid)}
}

/** QueryBlock's `accountsMetadata` → names/icons. */
function namesOf(server: string, meta: any): AccountNames {
  const out: AccountNames = {}
  for (const [uid, a] of Object.entries<any>(meta ?? {}))
    out[uid] = {name: String(a?.metadata?.name ?? ''), icon: mediaUrl(server, a?.metadata?.icon, 'S')}
  return out
}

/** The face-pile authors (first three) of these results, through the cached Account lookup: one request per distinct
 * author, never per row. */
async function lookupNames(server: string, infos: any[]): Promise<AccountNames> {
  const uids = [...new Set(infos.flatMap((i) => authorUids(i).slice(0, 3)))]
  const out: AccountNames = {}
  await Promise.all(
    uids.map(async (u) => {
      out[u] = await accountMeta(server, u).catch(() => ({name: '', icon: ''}))
    }),
  )
  return out
}

function isPublic(info: any): boolean {
  const v = info?.visibility
  return !(v === 2 || v === 'PRIVATE' || v === 'RESOURCE_VISIBILITY_PRIVATE')
}

// ─── documents ─────────────────────────────────────────────────────────────

// A daemon may reorder heads or serialize a base58btc CID in base32. Compare identities, not wire spellings.
function sameVersion(requested: string, returned: unknown): boolean {
  if (typeof returned !== 'string') return false
  if (requested === returned) return true // the address parser already validated the requested heads
  const canonical = (v: string) =>
    v
      .split('.')
      .map((h) => parseRevisionCid(h).toString())
      .sort()
      .join('.')
  try {
    return canonical(requested) === canonical(returned)
  } catch {
    return false
  }
}

function fetchResource(server: string, id: string, version?: string) {
  return api(server, 'Resource', {id: hmUrl(id) + (version ? `?v=${encodeURIComponent(version)}` : '')})
}

export async function fetchDocument(
  server: string,
  ref: string,
  version?: string,
  visited = new Set<string>(),
  exact = false,
  answer?: {resource: any},
): Promise<{ref: string; doc: any}> {
  if (visited.has(ref) || visited.size >= 10)
    throw new Error('This document has a redirect loop or too many redirects.')
  visited.add(ref)
  const res = answer ? answer.resource : await fetchResource(server, ref, version)
  if (res?.type === 'redirect') {
    // A move is not proof that another document is the requested revision.
    const republish = res.republish === true
    if (exact && !republish) throw new Error('The saved address redirects to another document.')
    if (version && !republish) throw new Error('The pinned document was redirected.')
    const target = res.redirectTarget
    const url = typeof target === 'string' ? target : target?.id
    const next = typeof url === 'string' ? planSeedRead(parseSeedAddress(url)) : null
    if (
      next?.kind !== 'read' ||
      next.address.source.kind !== 'account' ||
      (next.address.target.kind !== 'publication' && next.address.target.kind !== 'resource') ||
      next.address.fragment ||
      next.address.rawQuery !== null ||
      target?.version ||
      target?.blockRef ||
      Object.keys(target?.pageParams ?? {}).length
    )
      throw new Error('This redirect target is not a plain document.')
    const resolved = await fetchDocument(server, refOf(next.uid, next.address.target.path), version, visited, exact)
    // Display a republished body at the mirror. The target identity and version were checked at its own hop.
    return republish ? {ref, doc: resolved.doc} : resolved
  }
  if (res?.type !== 'document') {
    const what =
      res?.type === 'not-found'
        ? "This document doesn't exist on this server."
        : `This document is unavailable (${res?.type ?? 'unknown'}).`
    throw new Error(what)
  }
  const {uid, path} = parseRef(ref)
  if (
    (res.document?.account !== undefined && res.document.account !== uid) ||
    (res.document?.path !== undefined && res.document.path !== (path.length ? `/${path.join('/')}` : ''))
  )
    throw new Error('The server returned a different document.')
  if (version && !sameVersion(version, res.document?.version))
    throw new Error('The server did not return the requested document version.')
  return {ref, doc: res.document}
}

type EmbedCard = {title: string; summary: string; image: string; authors: Person[]; moreAuthors: number}

async function embedCard(server: string, link: string): Promise<EmbedCard> {
  const ref = refFromUrl(link)
  if (!ref) return {title: link, summary: '', image: '', authors: [], moreAuthors: 0}
  const {doc} = await fetchDocument(server, ref)
  const {uid, path} = parseRef(ref)
  const blockId = blockRefFromUrl(link)
  let content: HMBlockNode[] = doc.content ?? []
  if (blockId) {
    const find = (ns: HMBlockNode[]): HMBlockNode | null => {
      for (const n of ns) {
        if (n.block.id === blockId) return n
        const f = find(n.children ?? [])
        if (f) return f
      }
      return null
    }
    const hit = find(content)
    if (hit) content = [hit]
  }
  const summary = blockId ? plainText(content) : String(doc.metadata?.summary || plainText(content))
  const all = authorUids(doc)
  const authors = await Promise.all(all.slice(0, 3).map((a) => person(server, a)))
  return {
    title: titleOf(doc.metadata, path, uid),
    summary,
    image: mediaUrl(server, doc.metadata?.cover, 'M'),
    authors,
    moreAuthors: Math.max(0, all.length - 3),
  }
}

async function queryItems(server: string, query: any): Promise<DocItem[]> {
  const res = await api(server, 'QueryBlock', {query})
  const results: any[] = (res?.results ?? []).filter(isPublic)
  const limit = typeof query?.limit === 'number' && query.limit > 0 ? query.limit : 50
  const names = namesOf(server, res?.accountsMetadata)
  const counts = res?.interactionSummaries ?? {}
  return results.slice(0, limit).map((r) => itemOf(server, r, names, counts[String(r?.id?.id ?? '')]?.comments))
}

async function childItems(server: string, uid: string, path: string[], content: HMBlockNode[]): Promise<DocItem[]> {
  if (hasQueryTargetingSelf(content, uid, path)) return []
  const res = await api(server, 'Query', {
    includes: [{space: uid, path: path.length ? `/${path.join('/')}` : '', mode: 'Children'}],
  })
  const refd = referencedRefs(content)
  const results: any[] = (res?.results ?? []).filter(isPublic)
  const names = await lookupNames(server, results)
  return results.map((r: any) => itemOf(server, r, names)).filter((i: DocItem) => !refd.has(i.id))
}

/** Only a positive registration for this exact origin can turn a site URL into a document. */
async function resolveAddress(link: string): Promise<ReadPlan> {
  const address = parseSeedAddress(link)
  const plan = planSeedRead(address)
  if (plan.kind === 'web' && !siteUrlParts(/^https?:\/\//i.test(link) ? link : `https://${link}`)) return plan
  if (plan.kind !== 'web' && plan.kind !== 'resolve-site') return plan
  const uid = await siteHomeUid(plan.origin)
  return planSeedRead(address, {origin: plan.origin, uid})
}

/** A passage is a focused text row, not a render of the original block's children or media. */
function rangeBlock(block: HMBlock, start: number, end: number): HMBlock {
  const text = Array.from(block.text ?? '')
  if (start >= end || end > text.length)
    throw new Error('This reader cannot find the requested text range in this document version.')
  const annotations = block.annotations?.flatMap((annotation) => {
    const starts: number[] = []
    const ends: number[] = []
    annotation.starts?.forEach((from, i) => {
      const to = annotation.ends?.[i]
      if (!Number.isInteger(from) || to === undefined || !Number.isInteger(to)) return
      if (annotation.type === 'Embed' && (from < start || to > end)) return
      const left = Math.max(start, from)
      const right = Math.min(end, to)
      if (left < right) {
        starts.push(left - start)
        ends.push(right - start)
      }
    })
    return starts.length ? [{...annotation, starts, ends}] : []
  })
  const type = block.type === 'Code' ? 'Code' : 'Paragraph'
  return {id: block.id, type, text: text.slice(start, end).join(''), annotations}
}

// Match the shared app Pages tab: top-level embeds list direct page children in order;
// remaining page children are shown separately. Do not execute hosted HTML or tools here.
async function loadAppPages(server: string, uid: string, path: string[], content: HMBlockNode[]) {
  const results = await api(server, 'Query', {
    includes: [{space: uid, path: path.length ? `/${path.join('/')}` : '', mode: 'Children'}],
  })
  const remaining = new Map<string, DocItem>()
  for (const r of results?.results ?? []) {
    const child = r?.id?.path
    if (r?.metadata?.type !== 'hm://hyper.media/page' || !isPublic(r) || r?.id?.uid !== uid ||
        !Array.isArray(child) || child.length !== path.length + 1 || path.some((part, i) => part !== child[i])) continue
    const item = itemOf(server, {...r, path: child})
    remaining.set(item.id, item)
  }
  const listed: DocItem[] = []
  for (const {block} of content) {
    if (block.type !== 'Embed' || !block.id || !block.link) continue
    const ref = refFromUrl(block.link)
    if (!ref) continue
    const item = remaining.get(ref)
    if (!item) continue
    listed.push(item)
    remaining.delete(ref)
  }
  return {listed, unlisted: [...remaining.values()]}
}

function isCommentId(id: string): boolean {
  const address = parseSeedAddress(hmUrl(id))
  return address.kind === 'seed' && address.source.kind === 'account' && address.target.kind === 'resource' &&
    refOf(address.source.uid, address.target.path) === id
}

function checkedComment(resource: any, id: string, version?: string): {comment: RawComment; target: string} {
  const c = resource?.comment
  if (resource?.type !== 'comment' || resource.error || c?.id !== id || c.author !== id.split('/')[0] ||
      !isPublic(c) || String(c.visibility ?? '').toUpperCase().includes('PRIVATE') || !Array.isArray(c.content))
    throw new Error('This comment is unavailable.')
  if (version && !sameVersion(version, c.version))
    throw new Error('The server did not return the requested comment version.')
  const path = c.targetPath ?? ''
  if (typeof c.targetAccount !== 'string' || !c.targetAccount || typeof path !== 'string' || (path && !path.startsWith('/')))
    throw new Error('The server returned an invalid comment target.')
  const target = c.targetAccount + path
  const address = parseSeedAddress(hmUrl(target))
  if (address.kind !== 'seed' || address.source.kind !== 'account' ||
      (address.target.kind !== 'publication' && address.target.kind !== 'resource') ||
      address.source.uid !== c.targetAccount || refOf(address.source.uid, address.target.path) !== target)
    throw new Error('The server returned an invalid comment target.')
  return {comment: c, target}
}

async function buildCommentPage(
  server: string, requested: string, link: string, resource: any, id: string, version: Version,
  fragment: Fragment | null, expectedTarget?: string,
): Promise<DocPage> {
  if (fragment) throw new Error('This reader cannot display a comment fragment.')
  if (version.kind === 'latest-with-citation' || (version.kind === 'pinned' && version.heads.length !== 1))
    throw new Error('This reader cannot display that comment version selector.')
  const {comment, target} = checkedComment(resource, id, version.kind === 'pinned' ? version.value : undefined)
  if (expectedTarget !== undefined && expectedTarget !== target)
    throw new Error('This comment is on a different document.')

  // Always render the exact lookup, never the listing's (potentially newer or missing) copy. For a reply, read at most
  // its named root at the cited root version, if available. Losing context must not hide the selected reply.
  const rows = [rowOf(comment, {}, server)]
  const rootId = comment.threadRoot
  if (rootId && rootId !== id && isCommentId(rootId)) {
    try {
      const pin = comment.threadRootVersion || undefined
      if (pin) parseRevisionCid(pin)
      const root = checkedComment(await fetchResource(server, rootId, pin), rootId, pin)
      if (root.target === target && !root.comment.threadRoot && !root.comment.replyParent) {
        rows.unshift(rowOf(root.comment, {}, server))
        if (comment.replyParent === rootId) rows[1]!.parentName = rows[0]!.name
      }
    } catch {
      // The optional context may be missing or private on this gateway.
    }
  }
  return {
    ...noAttributes, ...noComment, ...noContact, ...shareFields(link),
    commentId: id, commentTarget: hmUrl(target), commentTargetHref: docHref(`@read:${server}|${hmUrl(target)}`),
    commentRows: rows, ref: requested, server, uid: '', path: '',
    title: comment.replyParent || comment.threadRoot ? 'Reply' : 'Comment', summary: plainText(comment.content), icon: '', error: '',
    authors: [], date: '', at: 0, blocks: [], children: [], dirHref: '', bookmarkUrl: '', version: '',
    ...noToolCall, ...noAppSettings, publicationKind: '', appPages: false, unlistedPages: [], siteName: '', siteIcon: '', exactUrl: '',
  }
}

async function buildPage(server: string, requested: string, link: string | undefined): Promise<DocPage> {
  let requestedRef: string
  let version: string | undefined
  let answer: {resource: any} | undefined
  let focus: Fragment | null = null
  let attributeMode = ''
  let appPages = false
  let exactUrl = ''
  // The block or range as written, to keep on a moved document's destination (rendered there by its block id).
  let rawFragment: string | null = null
  let appSettings = false
  let callId = ''
  if (link !== undefined) {
    const plan = await resolveAddress(link)
    if (plan.kind !== 'read') {
      if (plan.kind === 'unsupported') throw new Error(`This reader cannot open the requested ${plan.reason}.`)
      throw new Error('This link is not a Hypermedia document.')
    }
    const {target, fragment} = plan.address
    server = plan.origin ?? server
    if (target.kind === 'record') {
      if (fragment) throw new Error('This reader cannot display a comment fragment.')
      const id = `${target.record.author}/${target.record.tsid}`
      const pin = target.version.kind === 'pinned' ? target.version.value : undefined
      return buildCommentPage(server, requested, link, await fetchResource(server, id, pin), id, target.version,
        fragment, refOf(plan.uid, target.path))
    }
    appPages = target.kind === 'view' && target.view.name === 'app' && target.view.args[0] === 'pages' &&
      target.version.kind === 'latest' && !fragment
    appSettings = target.kind === 'view' && target.view.name === 'app' && target.view.args.length === 1 && target.view.args[0] === 'settings' && !fragment
    if (target.kind === 'view' && target.view.name === 'attributes' && target.view.placement === 'path' && plan.address.rawFragment === null &&
        target.version.kind !== 'latest-with-citation' && plan.address.query.every(({key}) => key === 'v' || key === 'tag')) {
      attributeMode = target.version.kind === 'pinned' ? 'Pinned version' : 'Latest version'
    }
    if (target.kind === 'view' && target.view.name === 'call' && target.view.placement === 'path' &&
        target.version.kind === 'latest' && plan.address.rawFragment === null) callId = target.view.args[0] ?? ''
    if (target.kind !== 'publication' && target.kind !== 'resource' && !appPages && !attributeMode && !appSettings && !callId)
      throw new Error(`This reader cannot display the requested ${target.kind}.`)
    focus = fragment
    requestedRef = refOf(plan.uid, target.path)
    version = target.version.kind === 'pinned' ? target.version.value : undefined
    if (target.kind === 'resource') {
      const resource = await fetchResource(server, requestedRef, version)
      if (resource?.type === 'comment')
        return buildCommentPage(server, requested, link, resource, requestedRef, target.version, fragment)
      if (resource?.type === 'contact') {
        if (fragment) throw new Error('This reader cannot display a contact fragment.')
        if (target.version.kind === 'pinned' && target.version.heads.length !== 1)
          throw new Error('This reader cannot display that contact version selector.')
        const contact = selectedContact(resource, plan.uid, target.path[0]!, version)
        // A contact is not a document: no uid/path for document-only loaders and no list or metadata lookups.
        return {
          ...noAttributes, ...noComment, ...contact, ...shareFields(link), ref: requested, server, uid: '', path: '',
          summary: '', icon: '', error: '', authors: [], date: '', at: 0, blocks: [], children: [], dirHref: '', bookmarkUrl: '',
          ...noToolCall, ...noAppSettings, publicationKind: '', appPages: false, unlistedPages: [], siteName: '', siteIcon: '', exactUrl: hmAddressOf(plan.uid, plan.address),
        }
      }
      // Older gateways know the daemon returned a contact but cannot serialize it as a Resource.
      // This is a refusal, not a contact body. Do not substitute an account's current contacts for this read.
      if (resource?.type === 'error' && resource.message === 'Unable to get resource with kind: contact' &&
          resource.id?.uid === plan.uid && resource.id?.path?.length === 1 && resource.id.path[0] === target.path[0])
        throw new Error('This server cannot display the requested contact record.')
      answer = {resource} // A TSID-shaped path may instead be a document. Reuse its Resource answer.
    }
    exactUrl = hmAddressOf(plan.uid, plan.address)
    rawFragment = plan.address.rawFragment
  } else {
    const {uid, path} = parseRef(requested)
    requestedRef = requested === '' ? await siteHomeUid(server) : refOf(uid, path)
    if (!requestedRef) throw new Error('This link is not a document.')
    exactUrl = hmUrl(requestedRef)
  }
  const {ref, doc} = await fetchDocument(server, requestedRef, version, new Set(), appPages || appSettings || !!attributeMode || !!callId || requested.startsWith('bookmark:'), answer)
  const {uid, path} = parseRef(ref)
  // After a move the page shown is the destination: its exact address is the destination with the block or range that
  // was rendered from it, so Page details and Pin describe (and reopen) the passage on screen.
  if (ref !== requestedRef) exactUrl = `${hmUrl(ref)}${rawFragment === null ? '' : `#${rawFragment}`}`
  const allContent: HMBlockNode[] = doc.content ?? []
  const toolId = !focus && doc.metadata?.type === 'hm://hyper.media/tool' ? hmUrl(ref) : ''
  const toolHref = toolId ? `${server}/hm/${toolId.slice(5)}` : ''
  if (callId) {
    if (!toolId) throw new Error('This address does not point to a tool.')
    const address = `${toolHref}/:call/${encodeURIComponent(callId)}`
    return {
      ...noAttributes, ...noComment, ...noContact, ...noAppSettings,
      publicationKind: '', ref: requested, server, uid, path: path.join('/'),
      title: `Run of ${titleOf(doc.metadata, path, uid)}`, summary: '', icon: '', error: '',
      authors: [], date: '', at: 0, blocks: [], children: [], dirHref: '', version: '',
      ...shareFields(address), bookmarkUrl: `${toolId}/:call/${encodeURIComponent(callId)}`, exactUrl: address,
      appPages: false, unlistedPages: [], siteName: '', siteIcon: '', toolId, callId, toolHref,
    }
  }
  if (appSettings && doc.metadata?.type !== 'hm://hyper.media/app') throw new Error('This address does not point to an app.')
  if (attributeMode) {
    const metadata = doc.metadata ?? {}
    if (typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('The server returned unreadable attributes.')
    const attributeRows = Object.entries(metadata).map(([key, value]) => ({
      key, value: typeof value === 'string' ? value : JSON.stringify(value),
    }))
    return {
      ...noComment, ...noContact, siteName: '', siteIcon: '', exactUrl, ref: requested, server, uid, path: path.join('/'), title: 'Attributes', summary: '', icon: '', error: '',
      authors: [], date: '', at: 0, blocks: [], children: [], dirHref: '', bookmarkUrl: '', attributeMode, attributeRows,
      version: typeof doc.version === 'string' ? doc.version : '', shareUrl: link!, shareAsUrl: false,
      ...noToolCall, ...noAppSettings, publicationKind: '', appPages: false, unlistedPages: [],
    }
  }
  if (appPages) {
    if (doc.metadata?.type !== 'hm://hyper.media/app') throw new Error('This address does not point to an app.')
    const {listed, unlisted} = await loadAppPages(server, uid, path, allContent)
    const name = titleOf(doc.metadata, path, uid)
    return {
      ...noAttributes, ...noComment, ...noContact, ref: requested, server, uid, path: path.join('/'), title: `${name} · Pages`, summary: '',
      icon: mediaUrl(server, doc.metadata?.icon, 'S'), error: '', authors: [], date: '', at: dateMs(doc.updateTime),
      blocks: [], children: listed, dirHref: '', version: typeof doc.version === 'string' ? doc.version : '',
      bookmarkUrl: canonicalBookmarkUrl(link!, {origin: server, uid}) ?? '', ...shareFields(link!),
      ...noToolCall, ...noAppSettings, publicationKind: '', appPages: true, unlistedPages: unlisted, siteName: '', siteIcon: '', exactUrl,
    }
  }
  let content = allContent
  if (focus) {
    const pending = [...allContent].reverse()
    let match: HMBlockNode | undefined
    while (pending.length) {
      const node = pending.pop()!
      if (node.block.id === focus.block) { match = node; break }
      const children = node.children ?? []
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!)
    }
    if (!match) throw new Error('This reader cannot find the requested block in this document version.')
    const block = focus.kind === 'range' ? rangeBlock(match.block, focus.start, focus.end) : match.block
    content = focus.kind === 'subtree' ? [match] : [{block}]
  }

  const names: Record<string, string> = {}
  await Promise.all(
    mentionLinks(content).map(async (link) => {
      const r = refFromUrl(link)
      if (!r) return
      const p = parseRef(r)
      if (p.path.length === 0) {
        names[link] = (await accountMeta(server, p.uid).catch(() => ({name: ''}))).name
      } else {
        const m = await api(server, 'ResourceMetadata', {id: hmUrl(r)}).catch(() => null)
        names[link] = String(m?.metadata?.name ?? '')
      }
    }),
  )

  const pending: Pending = {embeds: new Map(), queries: new Map()}
  const blocks = blocksToRows(content, {server, names}, pending)
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const work: Promise<unknown>[] = []
  for (const [id, link] of pending.embeds) {
    work.push(
      embedCard(server, link).then(
        (c) =>
          Object.assign(byId.get(id)!, {
            title: c.title,
            summary: c.summary,
            src: c.image,
            authors: c.authors,
            moreAuthors: c.moreAuthors,
          }),
        () => Object.assign(byId.get(id)!, {summary: 'This document is not available.', symbol: 'symbol:alert'}),
      ),
    )
  }
  for (const [id, query] of pending.queries) {
    work.push(
      queryItems(server, query).then(
        (items) => Object.assign(byId.get(id)!, {items}),
        () => Object.assign(byId.get(id)!, {summary: "Couldn't load this list."}),
      ),
    )
  }
  // Citation counts are not read here: the body never waits for them (loadInteractions, the `readInteractions`
  // resource, loads them beside it and is shared with Page details).
  const authorUids: string[] = Array.isArray(doc.authors) ? [...new Set<string>(doc.authors)] : []
  const [children, authors, site] = await Promise.all([
    focus ? Promise.resolve([]) : childItems(server, uid, path, content),
    Promise.all(authorUids.slice(0, 5).map((a) => person(server, a))),
    focus ? Promise.resolve({name: '', icon: ''}) : siteMeta(server, uid).catch(() => ({name: '', icon: ''})),
    Promise.all(work),
  ])
  // Only offer a star for an address this page actually represents. Keep a redirect,
  // escaped segment or selector from silently becoming the destination/latest page.
  const address = link
    ? canonicalBookmarkUrl(link, {origin: server, uid: parseRef(requestedRef).uid})
    : canonicalBookmarkUrl(hmUrl(requestedRef))
  return {
    ...noAttributes, ...noComment, ...noContact,
    publicationKind: publicationKind(doc.metadata?.type),
    ref: requested,
    server,
    uid,
    path: path.join('/'),
    title: titleOf(doc.metadata, path, uid),
    summary: String(doc.metadata?.summary ?? ''),
    icon: mediaUrl(server, doc.metadata?.icon, 'S'),
    error: '',
    authors,
    date: formatDate(doc.updateTime),
    at: dateMs(doc.updateTime),
    blocks,
    children,
    dirHref: directoryHref(uid),
    bookmarkUrl: ref === requestedRef ? address ?? '' : '',
    version: typeof doc.version === 'string' ? doc.version : '',
    toolId, callId, toolHref,
    appId: !focus && doc.metadata?.type === 'hm://hyper.media/app' ? hmUrl(ref) : '',
    appPinned: !!version,
    appSettings,
    appPages: false,
    unlistedPages: [],
    siteName: site.name,
    siteIcon: site.icon,
    exactUrl,
    ...shareFields(link || `${server}/hm/${hmUrl(ref).slice(5)}`),
  }
}

/** One document's interaction counts, shared by the reader's per-block counts and Page details. -1 is unknown. */
export type Interactions = {
  server: string
  ref: string
  citations: number
  comments: number
  blocks: {id: string; cites: number}[]
  error: string
}

/**
 * Loads `ref`'s InteractionSummary once for the reader and Page details. It is a separate request from the document,
 * so the body is readable while this is pending or after it fails (counts are then unknown, never guessed).
 */
export async function loadInteractions(server: string, ref: string): Promise<Interactions> {
  const out: Interactions = {server, ref, citations: -1, comments: -1, blocks: [], error: ''}
  if (!ref) return out
  const {uid, path} = parseRef(ref)
  try {
    const id = hmUrl(refOf(uid, path))
    const summary = await api(server, 'InteractionSummary', {
      id: {id, uid, path, version: null, blockRef: null, blockRange: null, hostname: null, scheme: null, latest: true},
    })
    const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : -1)
    out.citations = count(summary?.citations)
    out.comments = count(summary?.comments)
    out.blocks = [...citationCounts(summary?.blocks)].map(([id, cites]) => ({id, cites}))
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e)
  }
  return out
}

/** Per-block citation counts of the latest version of `uid/path`, from the server's InteractionSummary. */
export async function blockCitations(server: string, uid: string, path: string[]): Promise<Map<string, number>> {
  const id = hmUrl(refOf(uid, path))
  const summary = await api(server, 'InteractionSummary', {
    id: {id, uid, path, version: null, blockRef: null, blockRange: null, hostname: null, scheme: null, latest: true},
  })
  return citationCounts(summary?.blocks)
}

/** Keeps the positive whole-number citation counts of an InteractionSummary `blocks` record. */
export function citationCounts(blocks: unknown): Map<string, number> {
  const out = new Map<string, number>()
  if (!blocks || typeof blocks !== 'object') return out
  for (const [id, v] of Object.entries(blocks as Record<string, {citations?: unknown}>)) {
    const n = v?.citations
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) out.set(id, n)
  }
  return out
}

// The reader has already selected the address. Hand the sheet a URL only if its spelling is an
// encoded HTTP(S) URI: Foundation escapes IRI characters even when a WHATWG URL leaves them alone.
// RFC 3986: path = pchar or '/', query/fragment additionally allow '?'; brackets delimit an IPv6 host.
const pchar = "(?:[a-z0-9._~!$&'()*+,;=:@-]|%[a-f0-9]{2})"
const host = "(?:[a-z0-9._~!$&'()*+,;=-]+|\\[[a-f0-9:.]+\\])"
const queryOrFragment = `(?:${pchar}|[/?])*`
const encodedHttp = new RegExp(
  `^https?://${host}(?::[0-9]*)?(?:/(?:${pchar}|/)*)?(?:\\?${queryOrFragment})?(?:#${queryOrFragment})?$`,
  'i',
)

function shareFields(shareUrl: string) {
  // Even a URI can change spelling in URL mode (an uppercase scheme, a default port, etc.).
  let shareAsUrl = false
  try {
    shareAsUrl = encodedHttp.test(shareUrl) && new URL(shareUrl).href === shareUrl
  } catch {
    // Share the original as text when this host cannot represent it as a URL.
  }
  return {shareUrl, shareAsUrl}
}

function failedPage(server: string, ref: string, link: string | undefined, e: unknown): DocPage {
  const address = link === undefined ? null : parseSeedAddress(link)
  if (address && address.kind !== 'invalid') {
    const origin = address.kind === 'seed' ? address.source.origin : address.origin
    server = origin ?? server
  }
  const {uid, path} = link === undefined ? parseRef(ref) : {uid: '', path: [] as string[]}
  return {
    ...noAttributes, ...noComment, ...noContact,
    publicationKind: '',
    ref,
    server,
    uid,
    path: path.join('/'),
    title: '',
    summary: '',
    icon: '',
    error: e instanceof Error && e.message ? e.message : "Couldn't load this document.",
    authors: [],
    date: '',
    at: 0,
    blocks: [],
    children: [],
    dirHref: uid ? directoryHref(uid) : '',
    bookmarkUrl: '',
    version: '',
    ...noToolCall, ...noAppSettings,
    appPages: false,
    unlistedPages: [],
    siteName: '',
    siteIcon: '',
    exactUrl: '',
    ...shareFields(address && address.kind !== 'invalid' ? link ?? '' : ''),
  }
}

/** Match desktop: only a parent app/agent that lists this direct child owns its runtime. */
export async function resolveToolRuntime(gateway: string, toolId: string, standalone: string): Promise<string> {
  const {uid, path} = parseRef(refFromUrl(toolId) ?? '')
  const parent = path.length ? refOf(uid, path.slice(0, -1)) : ''
  if (!parent) return standalone
  let host
  try {
    host = (await fetchDocument(gateway, parent, undefined, new Set(), true)).doc
  } catch (e) {
    // A missing parent is consistent with a standalone tool; transport errors are not.
    if (e instanceof Error && e.message === "This document doesn't exist on this server.") return standalone
    throw e
  }
  const meta = host.metadata ?? {}
  if (!['hm://hyper.media/app', 'hm://hyper.media/agent'].includes(meta.type) ||
    !(host.content ?? []).some(({block}: HMBlockNode) => block.type === 'Embed' && block.id &&
      block.link && refFromUrl(block.link) === refFromUrl(toolId))) return standalone
  const named = [meta.appEnvironmentUrl, meta.agentServerUrl].find(x => typeof x === 'string' && x)
  if (named) return named
  const {doc: home} = parent === uid ? {doc: host} : await fetchDocument(gateway, uid)
  const site = home.metadata?.siteUrl
  if (typeof site !== 'string' || !site) return ''
  const endpoint = new URL('/hm/api/config', site)
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) return ''
  const response = await fetch(endpoint.href)
  if (!response.ok) throw new Error('Could not load the space runtime configuration.')
  const config = await response.json()
  return [config.appEnvironmentUrl, config.agentServerUrl].find(x => typeof x === 'string' && x) ?? ''
}

/** Fetch this visit's own page instead of adopting another visit's cached answer. */
export function fetchDocPage(server: string, ref: string): Promise<DocPage> {
  // Use the original link for parsing and Share, but retain the full scoped ref as the page identity.
  const route = ref.startsWith('bookmark:') ? {link: ref.slice(9), contextOrigin: null} : addressRouteOfRef(ref)
  const readServer = route?.contextOrigin ?? server
  return buildPage(readServer, ref, route?.link).catch((e) => failedPage(readServer, ref, route?.link, e))
}

export async function loadDoc(server: string, ref: string): Promise<DocPage> {
  const key = `${server}|${ref}`
  const hit = docCache.get(key)
  if (hit) return hit
  let p = inflight.get(key)
  if (!p) {
    const started = generation(server)
    p = fetchDocPage(server, ref).then((page) => {
      if (!page.error && generation(server) === started) docCache.set(key, page)
      return page
    })
    const request = p
    p.finally(() => {
      if (inflight.get(key) === request) inflight.delete(key)
    })
    inflight.set(key, p)
  }
  return p
}

/** Every doc on the Read stack (deduped, in order). A failed one comes back with `error` set, uncached. */
export async function loadDocs(server: string, refs: string[]): Promise<DocPage[]> {
  return Promise.all([...new Set(refs)].map((r) => loadDoc(server, r)))
}

// ─── directory ─────────────────────────────────────────────────────────────

/** The space's documents as a tree in reading order: siblings by title, children under their parent. */
export function treeOrder(server: string, uid: string, results: any[]): DirItem[] {
  type Node = {item: DirItem; kids: Node[]}
  const nodes = new Map<string, Node>()
  for (const r of results.filter(isPublic)) {
    const path: string[] = r?.path ?? r?.id?.path ?? []
    if (!path.length) continue
    const ref = refOf(uid, path)
    const title = titleOf(r?.metadata, path, uid)
    const kind = publicationKind(r?.metadata?.type) || (r?.isCollection === true ? 'Collection' : 'Document')
    nodes.set(path.join('/'), {
      item: {
        bookmarkUrl: `hm://${[uid, ...path].map(encodeURIComponent).join('/')}`,
        id: ref,
        href: docHref(ref),
        title,
        kind,
        depth: path.length - 1,
        path: path.join('/'),
      },
      kids: [],
    })
  }
  const roots: Node[] = []
  for (const [key, node] of nodes) {
    const parent = nodes.get(key.split('/').slice(0, -1).join('/'))
    if (parent && key.includes('/')) parent.kids.push(node)
    else roots.push(node)
  }
  const out: DirItem[] = []
  const walk = (ns: Node[], depth: number) => {
    ns.sort((a, b) => a.item.title.localeCompare(b.item.title) || a.item.kind.localeCompare(b.item.kind) || a.item.path.localeCompare(b.item.path))
    for (const n of ns) {
      out.push({...n.item, depth})
      walk(n.kids, depth + 1)
    }
  }
  walk(roots, 0)
  return out
}

// Keep only the latest listing per space. A superseded search must not repopulate it.
type DirectoryListing = {query: string; cursor: string; rows: any[]; page?: DirPage}
const dirCache = new Map<string, DirectoryListing>()

export async function loadDirectory(server: string, uid: string, query = '', cursor = ''): Promise<DirPage> {
  const base: DirPage = {uid, server, query, cursor, next: '', title: '', error: '', items: []}
  if (!uid || !server) return base
  const key = `${server}|${uid}`
  const last = dirCache.get(key)
  if (last?.query === query && last.cursor === cursor && last.page?.error === '') return last.page
  const previous = last?.query === query && cursor && (last.page?.next === cursor || last.cursor === cursor) ? last : undefined
  const listing: DirectoryListing = {query, cursor, rows: previous?.rows ?? []}
  dirCache.set(key, listing)
  try {
    const filters: Record<string, unknown>[] = [{spaceMatch: {space: uid}}]
    if (query) {
      filters.push({or: {filters: [
        {stringMatch: {key: 'name', value: query}},
        {missing: {key: 'name'}},
        {comparison: {key: 'name', operator: 'EQUAL', value: {stringValue: ''}}},
      ]}})
    }
    const [res, meta] = await Promise.all([
      queryDocuments(server, {
        filter: {and: {filters}},
        sort: [{attribute: 'BUILTIN_SORT_ATTRIBUTE_PATH'}],
        pageSize: 50,
        ...(cursor ? {pageToken: cursor} : {}),
      }),
      accountMeta(server, uid).catch(() => ({name: '', icon: ''})),
    ])
    if (!res || typeof res !== 'object' || Array.isArray(res) ||
        (res.documents !== undefined && !Array.isArray(res.documents)) ||
        (res.nextPageToken !== undefined && typeof res.nextPageToken !== 'string') ||
        (res.nextPageToken && res.nextPageToken === cursor)) throw new Error("Couldn't load this space.")
    const home: DirItem = {
      bookmarkUrl: hmUrl(uid), id: uid, href: docHref(uid), title: meta.name || 'Home',
      kind: 'Document', depth: 0, path: '',
    }
    const added = (res.documents ?? []).flatMap((row: any) =>
      row?.account === uid && typeof row.path === 'string' && row.path.startsWith('/')
        ? [{...row, path: row.path.slice(1).split('/')}]
        : [],
    )
    // A path-sorted descendant page can be entirely inside the first branch.
    // In a large browse, show direct children first; retain the fetched page for
    // Load more so descendants without a published parent are still reachable.
    let visible = [...listing.rows, ...added]
    if (!query && !cursor && res.nextPageToken && added.some((row: {path: string[]}) => row.path.length > 1)) {
      const level = await api(server, 'Query', {includes: [{space: uid, path: '', mode: 'Children'}]})
      if (!Array.isArray(level?.results)) throw new Error("Couldn't load this space.")
      visible = level.results
      listing.rows = [...added, ...visible]
    } else {
      listing.rows = visible
    }
    const items = [home, ...treeOrder(server, uid, visible).map((i) => ({...i, depth: i.depth + 1}))]
    return listing.page = {
      ...base,
      next: res.nextPageToken ?? '',
      title: meta.name || shortId(uid),
      items: query ? items.filter((i) => i.title.toLowerCase().includes(query)) : items,
    }
  } catch (e) {
    return listing.page = {
      ...base, title: previous?.page?.title ?? '', items: previous?.page?.items ?? [],
      error: e instanceof Error ? e.message : "Couldn't load the directory.",
    }
  }
}

// ─── authors ───────────────────────────────────────────────────────────────

const authorCache = new Map<string, AuthorPage>()

export async function loadAuthor(server: string, uid: string): Promise<AuthorPage> {
  const key = `${server}|${uid}`
  const hit = authorCache.get(key)
  if (hit) return hit
  const started = generation(server)
  const base: AuthorPage = {
    uid,
    server,
    name: shortId(uid),
    avatar: '',
    shortId: shortId(uid),
    summary: '',
    homeHref: docHref(uid),
    error: '',
    docs: [],
  }
  try {
    const a = await api(server, 'Account', {id: uid})
    if (a?.type === 'account-not-found') throw new Error("This account isn't known to this server.")
    const res = await api(server, 'Query', {includes: [{space: uid, path: '', mode: 'Children'}]})
    const results: any[] = (res?.results ?? []).filter(isPublic)
    const names = await lookupNames(server, results)
    const page: AuthorPage = {
      ...base,
      name: String(a?.metadata?.name || shortId(uid)),
      avatar: mediaUrl(server, a?.metadata?.icon, 'S'),
      summary: String(a?.metadata?.summary ?? ''),
      docs: results.map((r: any) => itemOf(server, r, names)),
    }
    if (generation(server) === started) authorCache.set(key, page)
    return page
  } catch (e) {
    return {...base, error: e instanceof Error ? e.message : "Couldn't load this profile."}
  }
}

export async function loadAuthors(server: string, uids: string[]): Promise<AuthorPage[]> {
  return Promise.all([...new Set(uids)].filter((u) => u).map((u) => loadAuthor(server, u)))
}

export function forgetAll(server: string) {
  forget(server)
  for (const m of [dirCache, authorCache] as Map<string, unknown>[])
    for (const k of [...m.keys()]) if (k.startsWith(server + '|')) m.delete(k)
}
