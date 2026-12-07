// pkg:read — loaders behind the Read tab's resources. Module-level caches (per server + ref) keep every doc on the
// stack answered instantly when the stack changes, so going Back never flashes. Failures are never cached.

import {
  canonicalBookmarkUrl,
  bookmarkRef,
  type Bookmark,
  type BookmarkCheck,
  type BookmarkSnapshot,
} from './bookmarks'
import {CID} from 'multiformats/cid'
import {
  appBookmarkAddress,
  appSectionKeys,
  appSectionOf,
  appSectionUrl,
  parseSeedAddress,
  planSeedRead,
  type AppSection,
  type Fragment,
  type ReadPlan,
  type SeedReference,
} from './address'
import {discoveryKind, type DiscoveryKind} from './discovery-kind'
import {api, siteConfig} from './client'
import {
  addressRouteOfRef,
  authorHref,
  blockRefFromUrl,
  directoryHref,
  docHref,
  hmUrl,
  linkTarget,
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
type AppFields = {
  appId: string
  appSection: AppSection | ''
  appSections: {key: AppSection; label: string; url: string; href: string}[]
  appToolCount: number
  appPageCount: number
  appTriggerCount: number
  appChildrenError: string
  appEnvironmentUrl: string
  appHomePage: string
  appMissingPublicNames: string[]
  appRequiredPrivateNames: string[]
}
const nonApp: AppFields = {
  appId: '',
  appSection: '',
  appSections: [],
  appToolCount: -1,
  appPageCount: -1,
  appTriggerCount: -1,
  appChildrenError: '',
  appEnvironmentUrl: '',
  appHomePage: '',
  appMissingPublicNames: [],
  appRequiredPrivateNames: [],
}
export type DocPage = AppFields & {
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
  appPages: boolean
  unlistedPages: DocItem[]
}
export type DirItem = {
  bookmarkUrl: string
  id: string
  href: string
  title: string
  kind: 'Document' | 'Collection' | 'Agent' | DiscoveryKind
  depth: number
  path: string
}
export type DirPage = {uid: string; server: string; title: string; error: string; items: DirItem[]}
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

async function person(server: string, uid: string): Promise<Person> {
  const m = await accountMeta(server, uid).catch(() => ({name: '', icon: ''}))
  return {uid, name: m.name || shortId(uid), avatar: m.icon, href: authorHref(uid), shortId: shortId(uid)}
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
      .map((h) => CID.parse(h).toString())
      .sort()
      .join('.')
  try {
    return canonical(requested) === canonical(returned)
  } catch {
    return false
  }
}

async function fetchDocument(
  server: string,
  ref: string,
  version?: string,
  visited = new Set<string>(),
  exact = false,
): Promise<{ref: string; doc: any}> {
  if (visited.has(ref) || visited.size >= 10)
    throw new Error('This document has a redirect loop or too many redirects.')
  visited.add(ref)
  const id = hmUrl(ref) + (version ? `?v=${encodeURIComponent(version)}` : '')
  const res = await api(server, 'Resource', {id})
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

// The app lists its top-level direct-child embeds in declaration order. Query supplies their
// published kinds and also the strays. Neither a path name nor runtime tooling establishes a kind.
type ChildSection = 'tools' | 'pages' | 'triggers'
function childSection(type: unknown): ChildSection | null {
  if (type === 'hm://hyper.media/tool') return 'tools'
  if (type === 'hm://hyper.media/page') return 'pages'
  if (type === 'hm://hyper.media/trigger') return 'triggers'
  return null
}

function directChild(uid: string, path: string[], childUid: unknown, child: unknown): child is string[] {
  return (
    childUid === uid &&
    Array.isArray(child) &&
    child.length === path.length + 1 &&
    path.every((part, i) => part === child[i]) &&
    typeof child[path.length] === 'string' &&
    !!child[path.length] &&
    !child[path.length].includes('/')
  )
}

function childRef(uid: string, path: string[], url: unknown): string | null {
  if (typeof url !== 'string') return null
  const plan = planSeedRead(parseSeedAddress(url))
  if (plan.kind !== 'read') return null
  const {target} = plan.address
  return (target.kind === 'publication' || target.kind === 'resource') && directChild(uid, path, plan.uid, target.path)
    ? refOf(uid, target.path)
    : null
}

async function loadAppChildren(server: string, uid: string, path: string[], content: HMBlockNode[]) {
  const res = await api(server, 'Query', {
    includes: [{space: uid, path: path.length ? `/${path.join('/')}` : '', mode: 'Children'}],
  })
  if (!Array.isArray(res?.results)) throw new Error('Missing child list.')
  const known = new Set<string>()
  const remaining = new Map<string, {kind: ChildSection; item: DocItem}>()
  for (const r of res.results) {
    const kind = childSection(r?.metadata?.type)
    const child = r?.id?.path
    if (!directChild(uid, path, r?.id?.uid, child)) continue
    known.add(refOf(uid, child))
    if (!kind || !isPublic(r)) continue
    const item = itemOf(server, {...r, path: child})
    item.href = linkTarget(hmUrl(item.id), server)
    remaining.set(item.id, {kind, item})
  }
  const listed: Record<ChildSection, DocItem[]> = {tools: [], pages: [], triggers: []}
  const unlisted: Record<ChildSection, DocItem[]> = {tools: [], pages: [], triggers: []}
  for (const {block} of content) {
    if (block.type !== 'Embed' || !block.id) continue
    const ref = childRef(uid, path, block.link)
    if (ref && !known.has(ref)) throw new Error('Unresolved child declaration.')
    const child = ref ? remaining.get(ref) : null
    if (ref && child) {
      listed[child.kind].push(child.item)
      remaining.delete(ref)
    }
  }
  for (const {kind, item} of remaining.values()) unlisted[kind].push(item)
  return {listed, unlisted}
}

// App config schemas are normally published as IPFS references. A schema document can point
// to that CID via schemaDefinition. Unknown/unavailable declarations do not prove a field missing.
async function requiredConfigNames(server: string, ref: unknown): Promise<string[]> {
  if (typeof ref !== 'string' || !ref) return []
  try {
    let cid = ref
    if (/^(hm|https?):\/\//i.test(ref)) {
      const plan = planSeedRead(parseSeedAddress(ref))
      if (plan.kind !== 'read') return []
      const {target} = plan.address
      if (target.kind !== 'publication' && target.kind !== 'resource') return []
      const version = target.version.kind === 'pinned' ? target.version.value : undefined
      const definition = await fetchDocument(server, refOf(plan.uid, target.path), version, new Set(), true)
      cid = definition.doc.metadata?.schemaDefinition
    }
    if (typeof cid !== 'string') return []
    cid = CID.parse(cid.replace(/^ipfs:\/\//, '')).toString()
    const schema = (await api(server, 'GetCID', {cid}))?.value
    if (
      schema?.type !== 'hm://hyper.media/struct' ||
      !schema.properties ||
      typeof schema.properties !== 'object' ||
      Array.isArray(schema.properties)
    )
      return []
    return Object.entries(schema.properties).flatMap(([name, entry]) =>
      name && (entry as {required?: unknown} | null)?.required === true ? [name] : [],
    )
  } catch {
    return []
  }
}

async function appConfigNames(server: string, metadata: any) {
  const [publicNames, appRequiredPrivateNames] = await Promise.all([
    requiredConfigNames(server, metadata.publicConfigSchema),
    requiredConfigNames(server, metadata.privateConfigSchema),
  ])
  const values = metadata.publicConfig
  const appMissingPublicNames =
    values == null
      ? publicNames
      : typeof values === 'object' && !Array.isArray(values)
        ? publicNames.filter((name) => !Object.hasOwn(values, name) || values[name] == null || values[name] === '')
        : []
  return {appMissingPublicNames, appRequiredPrivateNames}
}

/** Resolve the space fallback only when the independent runtime resource asks, never in buildPage. */
export async function spaceEnvironment(server: string, uid: string): Promise<string> {
  const {doc} = await fetchDocument(server, uid, undefined, new Set(), true)
  if (!doc?.metadata || typeof doc.metadata !== 'object' || Array.isArray(doc.metadata))
    throw new Error('Space metadata unavailable.')
  const site = doc.metadata.siteUrl
  if (site === undefined || site === '') return ''
  const address = parseSeedAddress(typeof site === 'string' ? site : '')
  if (address.kind !== 'web' || !/^https?:\/\//i.test(site)) throw new Error('Invalid space site.')
  const res = await fetch(`${address.origin}/hm/api/config`, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    headers: {Accept: 'application/json'},
    exactTimeout: 8000,
  } as RequestInit)
  if (!res.ok) throw new Error('Space configuration unavailable.')
  const cfg = await res.json()
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || cfg.registeredAccountUid !== uid)
    throw new Error('Unconfirmed space configuration.')
  const environment = cfg.appEnvironmentUrl || cfg.agentServerUrl || ''
  if (typeof environment !== 'string') throw new Error('Invalid space configuration.')
  return environment
}

async function buildPage(server: string, requested: string, link: string | undefined): Promise<DocPage> {
  let requestedRef: string
  let version: string | undefined
  let focus: Fragment | null = null
  let location: SeedReference | undefined
  let section: AppSection | null = null
  if (link !== undefined) {
    const plan = await resolveAddress(link)
    if (plan.kind !== 'read') {
      if (plan.kind === 'unsupported') throw new Error(`This reader cannot open the requested ${plan.reason}.`)
      throw new Error('This link is not a Hypermedia document.')
    }
    const {target, fragment} = plan.address
    location = plan.address
    section = appSectionOf(target)
    if (!section) throw new Error(`This reader cannot display the requested ${target.kind}.`)
    focus = fragment
    server = plan.origin ?? server
    requestedRef = refOf(plan.uid, target.path)
    version = target.version.kind === 'pinned' ? target.version.value : undefined
  } else {
    const {uid, path} = parseRef(requested)
    requestedRef = requested === '' ? await siteHomeUid(server) : refOf(uid, path)
    if (!requestedRef) throw new Error('This link is not a document.')
  }
  const {ref, doc} = await fetchDocument(
    server,
    requestedRef,
    version,
    new Set(),
    (section !== null && section !== 'home') || requested.startsWith('bookmark:'),
  )
  const {uid, path} = parseRef(ref)
  const allContent: HMBlockNode[] = doc.content ?? []
  const isApp = doc.metadata?.type === 'hm://hyper.media/app'
  if (section && section !== 'home' && !isApp) throw new Error('This address does not point to an app.')
  // A block reference on the root still reads the requested passage instead of substituting app Home.
  const showApp = isApp && (!focus || section !== 'home')
  const active = section ?? 'home'
  const shareUrl = link ?? `${server}/hm/${hmUrl(ref).slice(5)}`
  const bookmarkUrl = link
    ? canonicalBookmarkUrl(link, {origin: server, uid: parseRef(requestedRef).uid})
    : canonicalBookmarkUrl(hmUrl(requestedRef))
  const common = {
    ref: requested,
    server,
    uid,
    path: path.join('/'),
    title: titleOf(doc.metadata, path, uid),
    summary: String(doc.metadata?.summary ?? ''),
    icon: mediaUrl(server, doc.metadata?.icon, 'S'),
    error: '',
    date: formatDate(doc.updateTime),
    at: dateMs(doc.updateTime),
    dirHref: directoryHref(uid),
    bookmarkUrl: ref === requestedRef ? bookmarkUrl ?? '' : '',
    version: typeof doc.version === 'string' ? doc.version : '',
    shareUrl,
  }
  const authorsOfPage = () =>
    Promise.all(
      authorUids(doc)
        .slice(0, 5)
        .map((a) => person(server, a)),
    )
  if (showApp) {
    if (link && ref !== requestedRef) throw new Error('The app address redirects to another document.')
    const address = location ?? parseSeedAddress(shareUrl)
    if (address.kind !== 'seed') throw new Error('This app has no address.')
    const [groups, authors, config] = await Promise.all([
      loadAppChildren(server, uid, path, allContent).catch(() => null),
      authorsOfPage(),
      appConfigNames(server, doc.metadata),
    ])
    const isList = active === 'pages' || active === 'tools' || active === 'triggers'
    return {
      ...common,
      ...config,
      authors,
      blocks: [],
      appSection: active,
      appId: hmUrl(ref),
      bookmarkUrl: canonicalBookmarkUrl(appBookmarkAddress(address, uid)) ?? '',
      appSections: appSectionKeys.map((key) => {
        const url = appSectionUrl(address, key)
        const href = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? linkTarget(url, server) : docHref(`@site:${url}`)
        return {key, label: key[0]!.toUpperCase() + key.slice(1), url, href}
      }),
      appEnvironmentUrl: String(doc.metadata.appEnvironmentUrl || doc.metadata.agentServerUrl || ''),
      appHomePage: childRef(uid, path, doc.metadata.homePage) ? doc.metadata.homePage : '',
      appToolCount: groups?.listed.tools.length ?? -1,
      appPageCount: groups?.listed.pages.length ?? -1,
      appTriggerCount: groups?.listed.triggers.length ?? -1,
      appChildrenError: groups ? '' : "Couldn't load this app’s children.",
      children: isList && groups ? groups.listed[active] : [],
      appPages: active === 'pages',
      unlistedPages: isList && groups ? groups.unlisted[active] : [],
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
  const [children, authors] = await Promise.all([
    focus ? Promise.resolve([]) : childItems(server, uid, path, content),
    authorsOfPage(),
    Promise.all(work),
  ])
  return {...nonApp, ...common, authors, blocks, children, appPages: false, unlistedPages: []}
}

function failedPage(server: string, ref: string, link: string | undefined, e: unknown): DocPage {
  const address = link === undefined ? null : parseSeedAddress(link)
  if (address && address.kind !== 'invalid') {
    const origin = address.kind === 'seed' ? address.source.origin : address.origin
    server = origin ?? server
  }
  const {uid, path} = link === undefined ? parseRef(ref) : {uid: '', path: [] as string[]}
  return {
    ...nonApp,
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
    appPages: false,
    unlistedPages: [],
    shareUrl: address && address.kind !== 'invalid' ? link ?? '' : '',
  }
}

export async function loadDoc(server: string, ref: string): Promise<DocPage> {
  const key = `${server}|${ref}`
  const hit = docCache.get(key)
  if (hit) return hit
  let p = inflight.get(key)
  if (!p) {
    const started = generation(server)
    // Keep the full scoped ref in the cache key, but use the original link for parsing and Share.
    const route = ref.startsWith('bookmark:') ? {link: ref.slice(9), contextOrigin: null} : addressRouteOfRef(ref)
    const readServer = route?.contextOrigin ?? server
    p = buildPage(readServer, ref, route?.link).then(
      (page) => {
        if (!page.appChildrenError && generation(server) === started) docCache.set(key, page)
        return page
      },
      (e) => failedPage(readServer, ref, route?.link, e),
    )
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
    const type = r?.metadata?.type
    const kind = type === 'hm://hyper.media/agent' ? 'Agent' : discoveryKind(type) ?? (r?.isCollection === true ? 'Collection' : 'Document')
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

const dirCache = new Map<string, DirPage>()

export async function loadDirectory(server: string, uid: string): Promise<DirPage> {
  if (!uid) return {uid: '', server, title: '', error: '', items: []}
  const key = `${server}|${uid}`
  const hit = dirCache.get(key)
  if (hit) return hit
  const started = generation(server)
  try {
    const [res, meta] = await Promise.all([
      api(server, 'Query', {includes: [{space: uid, path: '', mode: 'AllDescendants'}]}),
      accountMeta(server, uid).catch(() => ({name: '', icon: ''})),
    ])
    if (!Array.isArray(res?.results)) throw new Error("Couldn't load this space.")
    const home: DirItem = {
      bookmarkUrl: hmUrl(uid),
      id: uid,
      href: docHref(uid),
      title: meta.name || 'Home',
      kind: 'Document',
      depth: 0,
      path: '',
    }
    const page: DirPage = {
      uid,
      server,
      title: meta.name || shortId(uid),
      error: '',
      items: [home, ...treeOrder(server, uid, res.results).map((i) => ({...i, depth: i.depth + 1}))],
    }
    if (generation(server) === started) dirCache.set(key, page)
    return page
  } catch (e) {
    return {uid, server, title: '', error: e instanceof Error ? e.message : "Couldn't load the directory.", items: []}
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
