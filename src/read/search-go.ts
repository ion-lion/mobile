// pkg:read — Search and go (Seed Browser direction, step 5). One field for addresses, search and questions.
// Addresses open through the existing exact-address path (open-site.ts) and never reach search. Typed words ask the
// Seed server's Search API; bookmarks and Ask are matched in the view, which already holds them.
import {api} from './client'

/** One Seed network result: where it opens and how its row reads. */
export type SearchHit = {kind: 'Doc' | 'Person' | 'Comment'; url: string; title: string; detail: string}

/** The answer for one (server, query): the Seed network results for typed words. */
export type SearchGo = {server: string; query: string; hits: SearchHit[]; error: string}

/** The fewest characters of typed text that start a network search. */
export const MIN_QUERY = 2
const MAX_HITS = 8

/** A single-label host followed only by a non-empty query or fragment: intranet?q=1, wiki#intro (sgLabelQualified). */
function labelQualified(value: string): boolean {
  const at = Math.min(...['?', '#'].map((c) => value.indexOf(c)).filter((i) => i >= 0), value.length)
  return at > 0 && at < value.length - 1 && /^[a-z0-9_-]+$/i.test(value.slice(0, at))
}

/**
 * Whether typed text reads as an address (search-go.contract's sgLooksAddress, the same rule): one word with a scheme,
 * a dot, a slash or a colon, which includes a single-label host with a port or path (localhost:4790/page), or a
 * single-label host followed only by a query or fragment (intranet?q=1, wiki#intro).
 */
export function looksAddress(value: string): boolean {
  return (
    value !== '' &&
    !value.includes(' ') &&
    (value.includes('://') ||
      value.toLowerCase().startsWith('hm:') ||
      ['.', '/', ':'].some((c) => value.includes(c)) ||
      labelQualified(value))
  )
}

/** A bare dotted hostname (hyper.media): an address that is also searched as words (sgBareHost). */
function bareHost(value: string): boolean {
  return value.includes('.') && !['/', '?', '#', ':'].some((c) => value.includes(c))
}

/**
 * The text a search runs for (search-go.contract's sgTyped): typed words, or a bare hostname. A link with a scheme,
 * path, query, fragment or port is never searched, so nothing of it reaches the server before the person opens it.
 */
export function searchText(input: string): string {
  const value = input.trim()
  if (value.length < MIN_QUERY) return ''
  // A link with a scheme is never searched, even with spaces in it (sgTyped's same rule).
  if (value.includes('://') || value.toLowerCase().startsWith('hm:')) return ''
  return !looksAddress(value) || bareHost(value) ? value : ''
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
    const kind = e.type === 'profile' || e.type === 'contact' ? 'Person' : e.type === 'comment' ? 'Comment' : 'Doc'
    const key = `${kind}|${url}|${e.commentId ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    // Where it lives: the site, then the nearest parent, never the result's own title.
    const parents = names.filter((n) => n !== title)
    const place = parents.length > 1 ? `${parents[0]} › ${parents[parents.length - 1]}` : parents[0] ?? ''
    const label = kind === 'Doc' ? 'Document' : kind === 'Person' ? 'Profile' : 'Comment'
    hits.push({kind, url, title, detail: place ? `${label} · ${place}` : label})
    if (hits.length === MAX_HITS) break
  }
  return hits
}

/** Answer the Search and go field for one server and text. Only typed words reach the network. */
export async function loadSearchGo(server: string, query: string): Promise<SearchGo> {
  const base = {server, query, hits: [] as SearchHit[], error: ''}
  const text = searchText(query)
  if (!text || server === '') return base
  try {
    const payload = await api(server, 'Search', {query: text})
    return {...base, hits: searchHits(payload?.entities)}
  } catch (e: any) {
    return {...base, error: e?.message || 'Search failed.'}
  }
}
