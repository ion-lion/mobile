// Typed names in Open site search the configured Seed gateway. Addresses use the exact-open path.
import {discoveryKind, type DiscoveryKind} from './discovery-kind'
import {api} from './client'

/** One Seed network result: where it opens and how its row reads. */
export type SearchHit = {rowId: string; kind: 'Doc' | 'Person' | 'Comment' | DiscoveryKind; url: string; title: string; detail: string}

/** The answer for one (server, query): the Seed network results for typed words. */
export type SearchGo = {server: string; query: string; hits: SearchHit[]; error: string}

/** The fewest characters of typed text that start a network search. */
export const MIN_QUERY = 2
const MAX_HITS = 8

const hasScheme = (value: string) => /^[a-z][a-z\d+.-]*:/i.test(value)

/** Prefer not searching an ambiguous address to disclosing a pasted host, path or credentials. */
export function searchText(input: string): string {
  const value = input.trim()
  if (value.length < MIN_QUERY || hasScheme(value)) return ''
  if (/[\/\\@?#]/.test(value)) return ''
  if (!/\s/.test(value) && (/[.:\[\]]/.test(value) || value.toLowerCase() === 'localhost')) return ''
  return value
}

function hmUrl(id: any): string {
  return typeof id?.id === 'string' && id.id.startsWith('hm://') ? id.id : ''
}

/** Map the Search API's entities to rows. A comment opens the document it is on. */
export function searchHits(entities: any[]): SearchHit[] {
  const hits: SearchHit[] = []
  const seen = new Set<string>()
  for (const e of entities ?? []) {
    const url = hmUrl(e?.id)
    const snippet = typeof e?.title === 'string' ? e.title.trim() : ''
    const names: string[] = (Array.isArray(e?.parentNames) ? e.parentNames : [])
      .filter((n: unknown): n is string => typeof n === 'string')
      .map((n: string) => n.trim())
      .filter((n: string) => n !== '')
    // A title match comes back cut short; the last parent name is then the whole title.
    const last = names[names.length - 1] ?? ''
    const whole = snippet !== '' && last !== snippet && last.startsWith(snippet)
    const title = whole ? last : snippet
    if (!url || !title) continue
    const kind = e.type === 'profile' || e.type === 'contact' ? 'Person' : e.type === 'comment' ? 'Comment' : discoveryKind(e.metadata?.type) ?? 'Doc'
    const key = `${kind}|${url}|${e.commentId ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    // Where it lives: the site, then the nearest parent, never the result's own title.
    const parents = names.filter((n) => n !== title)
    const place = parents.length > 1 ? `${parents[0]} › ${parents[parents.length - 1]}` : parents[0] ?? ''
    const label = kind === 'Doc' ? 'Document' : kind === 'Person' ? 'Profile' : kind
    hits.push({rowId: key, kind, url, title, detail: place ? `${label} · ${place}` : label})
    if (hits.length === MAX_HITS) break
  }
  return hits
}

// Search normally returns no document metadata. Look up at most four displayed documents, on
// the searched gateway, sharing concurrent lookups while typing. Never delay Search's fallback
// for a normal request timeout, queue more lookups, or label an exact version with latest metadata.
const LOOKUP_LIMIT = 4
const inFlight = new Map<string, Promise<DiscoveryKind | undefined>>()
function lookup(server: string, url: string) {
  const key = `${server}|${url}`
  const pending = inFlight.get(key)
  if (pending) return pending
  if (inFlight.size >= LOOKUP_LIMIT) return undefined
  const request = api(server, 'ResourceMetadata', {id: url}, 1000)
    .then(r => r?.id?.id === url ? discoveryKind(r.metadata?.type) : undefined)
    .catch(() => undefined)
    .finally(() => inFlight.delete(key))
  inFlight.set(key, request)
  return request
}

/** Answer the Search and go field for one server and text. Only typed words reach the network. */
export async function loadSearchGo(server: string, query: string): Promise<SearchGo> {
  const text = searchText(query)
  const base = {server, query: text ? query : '', hits: [] as SearchHit[], error: ''}
  if (!text || server === '') return base
  try {
    const payload = await api(server, 'Search', {query: text})
    const entities = Array.isArray(payload?.entities) ? payload.entities : []
    const hits = searchHits(entities)
    const known = new Set(entities.filter((e: any) => e?.metadata != null).map((e: any) => hmUrl(e.id)))
    let lookedUp = 0
    await Promise.all(hits.map(async hit => {
      if (hit.kind !== 'Doc' || known.has(hit.url) || /[?#]/.test(hit.url) || lookedUp >= LOOKUP_LIMIT) return
      lookedUp++
      const kind = await lookup(server, hit.url)
      if (kind) {
        hit.kind = kind
        hit.detail = hit.detail.replace(/^Document/, kind)
      }
    }))
    return {...base, hits}
  } catch (e: any) {
    return {...base, error: e?.message || 'Search failed.'}
  }
}
