// pkg:read — typed pages from the active, anonymous Seed reading server.
import {parseSeedAddress} from './address'
import {api, queryDocuments} from './client'
import {docHref, hmUrl, refOf} from './ids'

export type ExploreKind = 'All' | 'Documents' | 'Text blocks' | 'Conversations' | 'Spaces' | 'People'
export type ExploreRow = {kind: Exclude<ExploreKind, 'All'>; title: string; detail: string; url: string; href: string; document: string}
export type ExplorePage = {rows: ExploreRow[]; next: string}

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
  const document = hit?.id?.id
  if (typeof document !== 'string' || !document.startsWith('hm://') || /[?#|]/.test(document)) return null
  const parsed = parseSeedAddress(document)
  if (parsed.kind !== 'seed' || parsed.source.kind !== 'account' ||
      (parsed.target.kind !== 'publication' && parsed.target.kind !== 'resource')) return null
  const title = typeof hit.title === 'string' ? hit.title.trim() : ''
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
  const detail = Array.isArray(hit.parentNames) ? hit.parentNames.filter((part: unknown) => typeof part === 'string').join(' › ') : ''
  return {kind, title, detail, url, href: href ?? docHref(`@read:${server}|${url}`), document}
}

/** Search does not accept document predicates or alternative sort; compose those with QueryDocuments upstream. */
export async function loadExploreText(server: string, query: string, kind: ExploreKind, cursor = ''): Promise<ExplorePage> {
  const words = query.trim()
  if (!server || !words) return {rows: [], next: ''}
  const result = await api(server, 'Search', {
    query: words, ...filters[kind], includeBody: true, contextSize: 96, pageSize: 25,
    pageToken: cursor || undefined,
  })
  if (!Array.isArray(result?.entities) || typeof result.nextPageToken !== 'string' ||
      (cursor && result.nextPageToken === cursor)) throw new Error('Search failed')
  const rows = new Map<string, ExploreRow>()
  for (const hit of result.entities) {
    const row = exploreResult(server, kind, hit)
    if (row && !rows.has(row.url)) rows.set(row.url, row)
  }
  return {rows: [...rows.values()], next: result.nextPageToken}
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

export async function loadExploreDocuments(server: string, filter: Predicate | undefined, sort: ExploreSort, cursor = '', pageSize = 25) {
  const data = await queryDocuments(server, {...(filter ? {filter} : {}), sort: exploreDocumentSort(sort), pageSize, ...(cursor ? {pageToken: cursor} : {})})
  // The protobuf JSON omits empty repeated fields and empty tokens.
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      (data.documents !== undefined && !Array.isArray(data.documents)) ||
      (data.nextPageToken !== undefined && typeof data.nextPageToken !== 'string') ||
      (cursor && data.nextPageToken === cursor)) throw new Error('Search failed')
  const documents: {url: string; title: string}[] = []
  for (const row of data.documents ?? []) {
    if (typeof row.account !== 'string' || !row.account || (row.path && typeof row.path !== 'string')) continue
    const url = hmUrl(refOf(row.account, (row.path || '').split('/')))
    documents.push({url, title: typeof row.metadata?.name === 'string' ? row.metadata.name : ''})
  }
  return {documents, next: (data.nextPageToken ?? '') as string}
}

/** Resolve document predicates before filtering text hits. Never infer a full result from a partial page. */
export async function loadExploreIntersection(server: string, filter: Predicate, sort: ExploreSort, cap = 500) {
  const documents = new Set<string>()
  const cursors = new Set<string>()
  let cursor = ''
  let count = 0
  do {
    if (cursors.has(cursor)) throw new Error('Search failed')
    cursors.add(cursor)
    const page = await loadExploreDocuments(server, filter, sort, cursor, Math.min(100, cap - count))
    for (const document of page.documents.slice(0, cap - count)) documents.add(document.url)
    count += page.documents.length
    cursor = page.next
  } while (cursor && count < cap && cursors.size < Math.ceil(cap / 100) + 5)
  return {documents, truncated: Boolean(cursor) || count > cap}
}
