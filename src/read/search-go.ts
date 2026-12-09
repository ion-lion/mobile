// pkg:read — Search and go (Seed Browser direction, step 5). One field for addresses, search and questions.
// Addresses open through the existing exact-address path (open-site.ts) and never reach search. Typed words ask the
// Seed server's Search API; bookmarks and Ask are matched in the view, which already holds them.
import {searchAnonymously} from './client'
import {inputKind, isAddressKind, isSearchedKind, type InputKind} from './input-kind'

/** One Seed network result: where it opens and how its row reads. */
export type SearchHit = {kind: 'Doc' | 'Person' | 'Comment'; url: string; title: string; detail: string}

/** The answer for one (server, query): the Seed network results for typed words. */
/** `kind` is the query's InputKind (input-kind.ts), which the sheet's view uses for Open, Browse and Search. */
export type SearchGo = {server: string; query: string; kind: InputKind; hits: SearchHit[]; error: string}

/** The fewest characters of typed text that start a network search. */
export const MIN_QUERY = 2
const MAX_HITS = 8

/** Whether typed text is offered Open: one shared rule, input-kind.ts. */
export function looksAddress(value: string): boolean {
  return isAddressKind(inputKind(value))
}

/**
 * The text a search runs for: typed words, or a bare dotted host (input-kind.ts). A link, or a schemeless address with a
 * path, query, fragment or port (spaces after its host included), is never searched, so nothing of it reaches the
 * server before the person opens it.
 */
export function searchText(input: string): string {
  const value = input.trim()
  return value.length >= MIN_QUERY && isSearchedKind(inputKind(value)) ? value : ''
}

function hmUrl(id: any): string {
  return typeof id?.id === 'string' && id.id.startsWith('hm://') ? id.id : ''
}

/** Map the Search API's entities to rows. A comment opens the document it is on. */
type ContactLabel = {uid: string; name: string}

export function searchHits(entities: any[], labels: ContactLabel[] = [], query = ''): SearchHit[] {
  const aliases = new Map(labels.map(({uid, name}) => [`hm://${uid}`, name]))
  const profiles = new Map((entities ?? []).filter(e => e?.type === 'profile').map(e => [hmUrl(e.id), e.title]))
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
    const kind = e.type === 'profile' || e.type === 'contact' ? 'Person' : e.type === 'comment' ? 'Comment' : 'Doc'
    // A contact hit can locate a person, but its title may be another signer's alias.
    const publicTitle = e.type === 'contact' ? profiles.get(url) : whole ? last : snippet
    const title = kind === 'Person' ? aliases.get(url) || publicTitle || 'Unnamed person' : publicTitle
    if (!url || !title) continue
    const key = `${kind}|${url}|${e.commentId ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    // Where it lives: the site, then the nearest parent, never the result's own title.
    const parents = kind === 'Person' ? [] : names.filter((n) => n !== title)
    const place = parents.length > 1 ? `${parents[0]} › ${parents[parents.length - 1]}` : parents[0] ?? ''
    const label = kind === 'Doc' ? 'Document' : kind === 'Person' ? 'Profile' : 'Comment'
    hits.push({kind, url, title, detail: place ? `${label} · ${place}` : label})
    if (hits.length === MAX_HITS) break
  }
  const matching = [...aliases].filter(([, name]) => query && name.toLowerCase().includes(query.toLowerCase()))
    .map(([url, title]): SearchHit => ({kind: 'Person', url, title, detail: 'Profile'}))
  const known = new Set(matching.map(hit => hit.url))
  return [...matching, ...hits.filter(hit => hit.kind !== 'Person' || !known.has(hit.url))].slice(0, MAX_HITS)
}

/** Answer the Search and go field for one server and text. Only typed words reach the network. */
export async function loadSearchGo(server: string, query: string, labels: ContactLabel[] = []): Promise<SearchGo> {
  const base = {server, query, kind: inputKind(query), hits: [] as SearchHit[], error: ''}
  const text = searchText(query)
  if (!text || server === '') return base
  try {
    const payload = await searchAnonymously(server, text)
    return {...base, hits: searchHits(payload?.entities, labels, text)}
  } catch (e: any) {
    return {...base, hits: searchHits([], labels, text), error: e?.message || 'Search failed.'}
  }
}
