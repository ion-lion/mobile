// pkg:read — typed pages from the active, anonymous Seed reading server.
import {parseSeedAddress} from './address'
import {encode} from '../crypto/cbor'
import {apiUrl} from './client'
import {docHref, hmUrl, refOf} from './ids'
import {decodeEnvelope} from './superjson'

export type ExploreKind = 'All' | 'Documents' | 'Text blocks' | 'Conversations' | 'Spaces' | 'People'
export type ExploreRow = {kind: Exclude<ExploreKind, 'All'>; title: string; detail: string; url: string; href: string; document: string}
export type ExplorePage = {rows: ExploreRow[]; next: string}

/** Split a literal passage into display runs without changing any of its text. */
export function explorePassageRuns(passage: string, query: string): {offset: number; value: string; matched: boolean}[] {
  const terms = [...new Set(query.trim().split(/\s+/u).filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!terms.length) return []
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  let offset = 0
  return passage.split(new RegExp(`(${escaped.join('|')})`, 'giu'))
    .map((value, index) => {
      const run = {offset, value, matched: index % 2 === 1}
      offset += value.length
      return run
    })
    .filter(run => run.value !== '')
}

// Explore is deliberately independent of the signed-in identity, even on the app's own origin.
async function exploreRead(server: string, endpoint: 'Search' | 'QueryDocuments' | 'ListAccounts', params: Record<string, unknown>) {
  const origin = new URL(server).origin
  if (!/^https?:\/\//.test(origin) || origin !== server.replace(/\/+$/, '')) throw new Error('Search failed')
  const post = endpoint !== 'Search'
  const response = await fetch(apiUrl(origin, endpoint, post ? {} : params), {
    credentials: 'omit', redirect: 'error', exactTimeout: 15000,
    headers: {Accept: 'application/json', ...(post ? {'Content-Type': 'application/cbor'} : {})},
    ...(post ? {method: 'POST', body: encode(params)} : {}),
  } as RequestInit)
  if (!response.ok) throw new Error('Search failed')
  return decodeEnvelope(await response.json())
}

function pageFields(data: any, field: 'entities' | 'documents' | 'accounts', cursor: string) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || 'error' in data ||
      (data[field] !== undefined && !Array.isArray(data[field])) ||
      (data.nextPageToken !== undefined && typeof data.nextPageToken !== 'string') ||
      (cursor && data.nextPageToken === cursor)) throw new Error('Search failed')
  // POST protobuf JSON omits empty arrays/tokens. Search is a JS wrapper with an explicit array.
  if (field === 'entities' && !Array.isArray(data.entities)) throw new Error('Search failed')
  return {items: (data[field] ?? []) as unknown[], next: (data.nextPageToken ?? '') as string}
}

// Wire enum values from entities/v1alpha. Root title hits have type "profile" on the
// public API; only the requested scope says whether to open a space or a person.
const filters: Record<ExploreKind, {contentTypeFilter: number[]; entityKindFilter: number[]}> = {
  All: {contentTypeFilter: [0, 1, 2, 3], entityKindFilter: [1, 2, 3, 4]},
  Documents: {contentTypeFilter: [0], entityKindFilter: [2]},
  'Text blocks': {contentTypeFilter: [1], entityKindFilter: [1, 2]},
  Conversations: {contentTypeFilter: [2], entityKindFilter: [3]},
  Spaces: {contentTypeFilter: [0], entityKindFilter: [1]},
  // Anonymous callers don't have private contact rows. Root title hits supply public people.
  People: {contentTypeFilter: [0, 3], entityKindFilter: [1, 4]},
}

const blockSuffix = (range: any) =>
  range?.expanded === true ? '+' :
    Number.isSafeInteger(range?.start) && Number.isSafeInteger(range?.end) && range.start >= 0 && range.end >= range.start
      ? `[${range.start}:${range.end}]` : ''

export function exploreResult(server: string, scope: ExploreKind, hit: any): ExploreRow | null {
  const address = hit?.id?.id
  if (typeof address !== 'string' || !address.startsWith('hm://') || /[?#|]/.test(address)) return null
  const parsed = parseSeedAddress(address)
  if (parsed.kind !== 'seed' || parsed.source.kind !== 'account' ||
      (parsed.target.kind !== 'publication' && parsed.target.kind !== 'resource')) return null
  const document = hmUrl(refOf(parsed.source.uid, parsed.target.path))
  let title = typeof hit.title === 'string' ? hit.title.trim() : ''
  if (!title) return null
  const root = parsed.target.path.length === 0
  const id = hit.id
  let kind: ExploreRow['kind']
  let url = document
  let href: string | undefined
  if (hit.type === 'comment') {
    kind = 'Conversations'
    if (typeof hit.commentId !== 'string' || !/^[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(hit.commentId)) return null
    url = `${document}/:comments/${hit.commentId}`
  } else if (hit.type === 'document' && id.blockRef) {
    kind = 'Text blocks'
    if (typeof id.blockRef !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(id.blockRef)) return null
    const v = typeof id.version === 'string' && id.version ? `?v=${encodeURIComponent(id.version)}` : ''
    url += `${v}#${id.blockRef}${blockSuffix(id.blockRange)}`
  } else if (hit.type === 'contact' || hit.type === 'profile' || (hit.type === 'document' && root)) {
    if (!root) return null
    kind = scope === 'Spaces' || (scope === 'All' && hit.type !== 'contact') ? 'Spaces' : 'People'
    if (kind === 'People') {
      url += '/:profile'
      // Author uses the browser's selected reader; `bookmark` preserves the signed view URL.
      href = `/a/${encodeURIComponent(parsed.source.uid)}?bookmark=${encodeURIComponent(url)}&bookmarkServer=${encodeURIComponent(server)}`
    }
  } else if (hit.type === 'document') {
    kind = 'Documents'
    if (id.latest === false && typeof id.version === 'string' && id.version) url += `?v=${encodeURIComponent(id.version)}`
  } else return null
  if (scope !== 'All' && kind !== scope) return null
  const names: string[] = Array.isArray(hit.parentNames)
    ? hit.parentNames.filter((part: unknown): part is string => typeof part === 'string' && part !== '')
    : []
  // Passage/comment titles are the server's plain match text; preserve it for the view to highlight.
  const last = names[names.length - 1]
  if (kind === 'Documents' && last?.startsWith(title)) title = last
  if (last === title) names.pop()
  return {kind, title, detail: names.join(' › '), url, href: href ?? docHref(`@read:${server}|${url}`), document}
}

/** Search does not accept document predicates or alternative sort; compose those with QueryDocuments upstream. */
export async function loadExploreText(server: string, query: string, kind: ExploreKind, cursor = '', pageSize = 25): Promise<ExplorePage> {
  const words = query.trim()
  if (!server || !words) return {rows: [], next: ''}
  const result = await exploreRead(server, 'Search', {
    query: words, ...filters[kind], includeBody: true, contextSize: 96, pageSize,
    pageToken: cursor || undefined,
  })
  const {items, next} = pageFields(result, 'entities', cursor)
  const rows = new Map<string, ExploreRow>()
  for (const hit of items.slice(0, pageSize)) {
    const row = exploreResult(server, kind, hit)
    if (row && !rows.has(row.url)) rows.set(row.url, row)
  }
  return {rows: [...rows.values()], next}
}

export type ExploreFilters = {
  authors: string[]
  /** Inclusive start and exclusive end instants; the UI converts local calendar days. */
  start?: string
  end?: string
  attributes: ({key: string; operator: 'Exists'} | {key: string; operator: 'Is' | 'Contains'; value: string})[]
}
export type ExploreSort = 'Relevance' | 'Recently updated' | 'Oldest first' | 'Title'

type Predicate = Record<string, unknown>
export function documentPredicate(filters: ExploreFilters): Predicate | undefined {
  const predicates: Predicate[] = []
  const authors = [...new Set(filters.authors)].map(author => ({authorMatch: {author}}))
  if (authors.length) predicates.push(authors.length === 1 ? authors[0]! : {or: {filters: authors}})
  if (filters.start || filters.end) {
    if (filters.start && filters.end && !(Date.parse(filters.start) < Date.parse(filters.end)))
      throw new Error('Choose an end date on or after the start date.')
    predicates.push({timeRange: {field: 'UPDATE_TIME', ...(filters.start ? {start: filters.start} : {}), ...(filters.end ? {end: filters.end} : {})}})
  }
  for (const rule of filters.attributes) {
    const key = rule.key.trim()
    if (!key) throw new Error('Choose an attribute.')
    if (rule.operator === 'Exists') predicates.push({exists: {key}})
    else if (rule.operator === 'Contains') predicates.push({stringMatch: {key, value: rule.value, caseSensitive: false}})
    else predicates.push({comparison: {key, operator: 'EQUAL', value: {stringValue: rule.value}}})
  }
  if (!predicates.length) return undefined
  return predicates.length === 1 ? predicates[0] : {and: {filters: predicates}}
}

export function exploreDocumentSort(sort: ExploreSort) {
  if (sort === 'Title') return [{attribute: 'BUILTIN_SORT_ATTRIBUTE_NAME'}]
  if (sort === 'Oldest first') return [{attribute: 'BUILTIN_SORT_ATTRIBUTE_CREATE_TIME'}]
  return [{attribute: 'BUILTIN_SORT_ATTRIBUTE_UPDATE_TIME', descending: true}]
}

type Dates = {created?: number; updated?: number}
type ExploreDocument = Dates & {url: string; title: string}

function timestamp(value: unknown): number | undefined {
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? time : undefined
}

export async function loadExploreDocuments(server: string, filter: Predicate | undefined, sort: ExploreSort, cursor = '', pageSize = 25) {
  const data = await exploreRead(server, 'QueryDocuments', {
    ...(filter ? {filter} : {}), sort: exploreDocumentSort(sort), pageSize, ...(cursor ? {pageToken: cursor} : {}),
  })
  const {items, next} = pageFields(data, 'documents', cursor)
  const documents: ExploreDocument[] = []
  for (const row of items.slice(0, pageSize) as any[]) {
    if (typeof row?.account !== 'string' || !row.account || (row.path !== undefined && typeof row.path !== 'string')) continue
    const url = hmUrl(refOf(row.account, (row.path || '').split('/')))
    documents.push({url, title: typeof row.metadata?.name === 'string' ? row.metadata.name.trim() : '',
      created: timestamp(row.createTime), updated: timestamp(row.updateTime)})
  }
  return {documents, next, count: items.length}
}

/** Resolve document predicates before filtering text hits. Never infer a full result from a partial page. */
export async function loadExploreIntersection(server: string, filter: Predicate, sort: ExploreSort, cap = 500) {
  const metadata = new Map<string, ExploreDocument>()
  const cursors = new Set<string>()
  let cursor = ''
  let count = 0
  do {
    if (cursors.has(cursor)) throw new Error('Search failed')
    cursors.add(cursor)
    const page = await loadExploreDocuments(server, filter, sort, cursor, Math.min(100, cap - count))
    for (const document of page.documents) metadata.set(document.url, document)
    count += page.count
    cursor = page.next
    if (cursor && cursors.has(cursor)) throw new Error('Search failed')
  } while (cursor && count < cap && cursors.size < Math.ceil(cap / 100) + 5)
  return {documents: new Set(metadata.keys()), metadata, truncated: Boolean(cursor) || count > cap}
}

// The source contract does not expose private adapter fields (e.g. the parent URL).
export type ExploreResults = {rows: Omit<ExploreRow, 'document'>[]; next: string; truncated: boolean; error: string}
const PAGE_SIZE = 25
const SEARCH_WINDOW_SIZE = 75
const WINDOW_PAGES = 5
const WINDOW_CACHE_SIZE = 8
const emptyResults = (): ExploreResults => ({rows: [], next: '', truncated: false, error: ''})

function localDay(value: string, following: boolean): string | undefined {
  if (!value) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Enter a valid date.')
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  const date = new Date(0)
  date.setHours(0, 0, 0, 0)
  date.setFullYear(year, month - 1, day)
  if (year < 1 || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day)
    throw new Error('Enter a valid date.')
  if (following) {
    // A local day may have 23 or 25 hours. Reset to midnight even if the starting midnight was skipped.
    date.setDate(date.getDate() + 1)
    date.setHours(0, 0, 0, 0)
  }
  return date.toISOString()
}

function documentRow(server: string, doc: ExploreDocument): ExploreRow | null {
  const root = !doc.url.slice(5).includes('/')
  return exploreResult(server, root ? 'Spaces' : 'Documents', {
    type: 'document', id: {id: doc.url}, title: doc.title || (root ? 'Untitled space' : 'Untitled document'),
  })
}

async function peoplePage(server: string, cursor: string, pageSize: number) {
  // The server's NAME ordering for ListAccounts is internal account-ID order, not display name.
  const data = await exploreRead(server, 'ListAccounts', {pageSize, ...(cursor ? {pageToken: cursor} : {})})
  const {items, next} = pageFields(data, 'accounts', cursor)
  const people: {row: ExploreRow; dates: Dates}[] = []
  for (const item of items.slice(0, pageSize) as any[]) {
    if (typeof item?.id !== 'string' || !item.id || item.aliasAccount) continue
    const home = item.homeDocumentInfo
    const title = [item.profile?.name, home?.metadata?.name, item.metadata?.name]
      .find(name => typeof name === 'string' && name.trim()) ?? 'Unnamed person'
    const row = exploreResult(server, 'People', {type: 'profile', id: {id: `hm://${item.id}`}, title})
    if (!row) continue
    if (typeof item.profile?.description === 'string') row.detail = item.profile.description
    people.push({row, dates: {created: timestamp(home?.createTime), updated: timestamp(item.profile?.updateTime) ?? timestamp(home?.updateTime)}})
  }
  return {people, next}
}

async function windowOf<T>(load: (cursor: string) => Promise<{items: T[]; next: string}>) {
  const entries: T[] = []
  const seen = new Set<string>()
  let next = ''
  do {
    if (seen.has(next)) throw new Error('Search failed')
    seen.add(next)
    const page = await load(next)
    entries.push(...page.items)
    next = page.next
    if (next && seen.has(next)) throw new Error('Search failed')
  } while (next && seen.size < WINDOW_PAGES)
  return {entries, truncated: next !== ''}
}

function bySort(sort: ExploreSort, metadata: Map<string, Dates>, rowKey: (row: ExploreRow) => string) {
  const byUrl = (a: ExploreRow, b: ExploreRow) => a.url === b.url ? 0 : a.url < b.url ? -1 : 1
  if (sort === 'Title') return (a: ExploreRow, b: ExploreRow) =>
    a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || byUrl(a, b)
  const newest = sort === 'Recently updated'
  const dateOf = (row: ExploreRow) => metadata.get(rowKey(row))?.[newest ? 'updated' : 'created']
    ?? (newest ? -Infinity : Infinity)
  return (a: ExploreRow, b: ExploreRow) => (newest ? dateOf(b) - dateOf(a) : dateOf(a) - dateOf(b)) || byUrl(a, b)
}

// Read precise document timestamps in batches, not one request per search hit. Search's versionTime
// is locale-formatted and not comparable, and does not give document creation time.
async function textDates(server: string, rows: ExploreRow[]): Promise<Map<string, Dates>> {
  const urls = [...new Set(rows.map(row => row.document))]
  const metadata = new Map<string, Dates>()
  for (let i = 0; i < urls.length; i += 75) {
    const slice = urls.slice(i, i + 75)
    const matches = slice.map(url => ({urlMatch: {url}}))
    const page = await loadExploreDocuments(server, matches.length === 1 ? matches[0] : {or: {filters: matches}}, 'Relevance', '', slice.length)
    if (page.next) throw new Error('Search failed') // At most one current document per canonical URL.
    for (const doc of page.documents) metadata.set(doc.url, doc)
  }
  return metadata
}

function pageResult(rows: ExploreRow[], next: string, truncated = false): ExploreResults {
  return {rows: rows.map(({kind, title, detail, url, href}) => ({kind, title, detail, url, href})), next, truncated, error: ''}
}

// A bounded sorted/intersection window is frozen across Load more. Do not replay RPCs per page,
// or reorder already visible results when the index changes. Scope every cursor to its inputs.
const windows = new Map<string, {scope: string; rows: ExploreRow[]; truncated: boolean}>()
let windowId = 0

function windowPage(id: string, window: {rows: ExploreRow[]; truncated: boolean}, offset: number) {
  const end = offset + PAGE_SIZE
  return pageResult(window.rows.slice(offset, end), end < window.rows.length ? `${id}:${end}` : '', window.truncated)
}

/** Load the selected Explore scope from exactly one public reader. Only the app handles Your spaces. */
export async function loadExploreResults(
  server: string, query: string, kind: string, sort: string, authors: string[], start: string, end: string,
  key: string, operator: string, value: string, cursor: string,
): Promise<ExploreResults> {
  if (!server || kind === 'Your spaces') return emptyResults()
  try {
    server = server.replace(/\/+$/, '')
    const words = query.trim()
    const selected = (Object.hasOwn(filters, kind) ? kind : 'All') as ExploreKind
    const order: ExploreSort = sort === 'Title' || sort === 'Recently updated' || sort === 'Oldest first' ? sort : 'Relevance'
    let predicate: Predicate | undefined
    try {
      predicate = documentPredicate({authors: authors.filter(Boolean), start: localDay(start, false), end: localDay(end, true),
        attributes: !key.trim() ? [] : [{key, operator: operator === 'Exists' || operator === 'Contains' ? operator : 'Is', value}]})
    } catch (error) {
      return {...emptyResults(), error: error instanceof Error ? error.message : 'Search failed'}
    }
    const root = {pathMatch: {path: ''}}
    const kindFilter = selected === 'Documents' ? {not: {filter: root}}
      : selected === 'Spaces' || selected === 'People' ? root : undefined
    const scopedPredicate = kindFilter && predicate ? {and: {filters: [kindFilter, predicate]}} : kindFilter ?? predicate
    // Without text there are no passage or conversation matches to enumerate.
    if (!words && (selected === 'Text blocks' || selected === 'Conversations')) return emptyResults()
    if (!words && (selected !== 'People' || predicate)) {
      const {documents, next} = await loadExploreDocuments(server, scopedPredicate, order, cursor)
      const rows = documents.map(doc => selected === 'People'
        ? exploreResult(server, 'People', {type: 'profile', title: doc.title || 'Unnamed person', id: {id: doc.url}})
        : documentRow(server, doc))
        .filter((row): row is ExploreRow => row !== null && (selected === 'All' || row.kind === selected))
      return pageResult(rows, next)
    }
    if (order === 'Relevance' && !predicate) {
      if (!words) {
        const {people, next} = await peoplePage(server, cursor, PAGE_SIZE)
        return pageResult(people.map(person => person.row), next)
      }
      const {rows, next} = await loadExploreText(server, words, selected, cursor)
      return pageResult(rows, next)
    }

    const scope = JSON.stringify([server, words, selected, order, predicate])
    if (cursor) {
      const match = /^(\d+):(\d+)$/.exec(cursor)
      const window = match && windows.get(match[1]!)
      const offset = match ? Number(match[2]) : 0
      if (!window || window.scope !== scope || offset <= 0 || offset % PAGE_SIZE || offset >= window.rows.length)
        throw new Error('Search failed')
      windows.delete(match![1]!)
      windows.set(match![1]!, window)
      return windowPage(match![1]!, window, offset)
    }

    let rows: ExploreRow[]
    let truncated: boolean
    if (!words) {
      const people = await windowOf(async token => {
        const page = await peoplePage(server, token, SEARCH_WINDOW_SIZE)
        return {items: page.people, next: page.next}
      })
      const byAccount = new Map(people.entries.map(({row, dates}) => [row.url, {row, dates}]))
      rows = [...byAccount.values()].map(({row}) => row)
      const dates = new Map([...byAccount].map(([url, person]) => [url, person.dates]))
      rows.sort(bySort(order, dates, row => row.url))
      truncated = people.truncated
    } else {
      const intersection = predicate ? await loadExploreIntersection(server, scopedPredicate!, order) : undefined
      if (intersection && !intersection.documents.size) return pageResult([], '', intersection.truncated)
      const text = await windowOf(async token => {
        const page = await loadExploreText(server, words, selected, token, SEARCH_WINDOW_SIZE)
        return {items: intersection ? page.rows.filter(row => intersection.documents.has(row.document)) : page.rows, next: page.next}
      })
      const unique = new Map<string, ExploreRow>()
      for (const row of text.entries) if (!unique.has(row.url)) unique.set(row.url, row)
      rows = [...unique.values()]
      if (order !== 'Relevance') {
        const dates = order === 'Title' ? new Map<string, Dates>() : intersection?.metadata ?? await textDates(server, rows)
        rows.sort(bySort(order, dates, row => row.document))
      }
      truncated = text.truncated || (intersection?.truncated ?? false)
    }
    const id = String(++windowId)
    const window = {scope, rows, truncated}
    if (rows.length > PAGE_SIZE) {
      windows.set(id, window)
      if (windows.size > WINDOW_CACHE_SIZE) windows.delete(windows.keys().next().value!)
    }
    return windowPage(id, window, 0)
  } catch {
    return {...emptyResults(), error: 'Search failed'}
  }
}
