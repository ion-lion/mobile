// pkg:read — What typed text in Search and go is, decided once and used everywhere: by the Search request
// (search-go.ts), by the submission path (open-site.ts), and by the sheet's view, which reads it from the readSearch
// answer (search-go.contract's sgKind mirrors it only for the instant before that answer arrives).

/**
 * The kind of typed text:
 * - `link`: it has a scheme (`https://…`, `hm:…`), even with spaces in it. Opened (and refused if invalid), never searched.
 * - `address`: a schemeless host with something after it: a path (even a bare `/`), a non-empty query or fragment, or a
 *   port (`example.com/a b?x#y`, `localhost:4790/page`, `intranet/`, `bücher/katalog`, `intranet?q=1`, `wiki#intro`,
 *   `intranet? q=1`).
 *   The host may be internationalized; spaces may follow it. Opened, never searched.
 * - `host`: a bare dotted host (`hyper.media`): offered to open, and also searched as words.
 * - `malformed`: shaped like an address (a host-like first word with a dot, a colon, or a path, query or fragment
 *   after it) that Browse cannot parse (`localhost:99999/x`, `exa%mple.com/x`). Never searched, and not offered
 *   Open or Browse: the sheet says it cannot be opened.
 * - `words`: everything else, including a word ending in `?` or `#`. Searched.
 * - `''`: nothing typed.
 */
export type InputKind = '' | 'link' | 'address' | 'host' | 'malformed' | 'words'

/**
 * The hostname Browse would open for schemeless `value`: the same URL parsing and hostname normalization as
 * open-site.ts (`new URL('https://' + value)`, after NFC), so an internationalized dot (。．｡), a decomposed accent or
 * an IDNA label is read exactly as Browse reads it. Null when Browse could not parse it.
 */
function browseHost(value: string): string | null {
  try {
    return new URL(`https://${value.normalize('NFC')}`).hostname || null
  } catch {
    return null
  }
}

/**
 * Classifies trimmed typed text; see InputKind. Address-likeness is decided first, before any fallback to words, so
 * no address-like draft can reach Search:
 * - a link with a scheme (`://`, `hm:`) is a link, even with spaces in it;
 * - a network-path reference (`//host/path?q`) is address-like;
 * - so is a draft whose first whitespace-delimited token is host-shaped: a dot inside it (as written, or as Browse
 *   normalizes an internationalized dot), a colon with something after it (a port), or a single label followed by a
 *   path, a non-empty query or fragment, whether directly or after a stray space (`example.com /path?q`); the query
 *   or fragment may itself start with a space (`intranet? q=1`).
 * An address-like draft Browse parses (with no whitespace in its host) is an address (or a bare `host`); one it cannot
 * parse is `malformed`. Everything else, ordinary multi-word text included, is words.
 */
export function inputKind(input: string): InputKind {
  const value = input.trim()
  if (!value) return ''
  if (value.includes('://') || value.toLowerCase().startsWith('hm:')) return 'link'
  const networkPath = value.startsWith('//')
  const body = networkPath ? value.slice(2) : value
  const first = body.split(/\s/, 1)[0]!
  const cut = Math.min(...['/', '?', '#'].map((c) => first.indexOf(c)).filter((i) => i >= 0), first.length)
  const host = first.slice(0, cut)
  const after = body.slice(first.length).trimStart()
  const strayQualifier = after !== '' && '/?#'.includes(after[0]!)
  const firstHostname = host === '' ? null : browseHost(host)
  // A dot that ends the word ("Mr.", "e.g." at a sentence end) is punctuation, not a host.
  const dotted = (host.includes('.') && !host.endsWith('.')) || !!firstHostname?.replace(/\.$/, '').includes('.')
  const port = /:./.test(host)
  // The qualifier is read from the full draft, not the first word, so `intranet? q=1` and `wiki# intro` (a space
  // after the `?` or `#`) are addresses as Browse reads them, while a lone trailing `?` or `#` (`why?`) is not.
  const qualifier = body.slice(host.length)
  const qualified = cut < first.length && (qualifier[0] === '/' || qualifier.slice(1).trim() !== '')
  const addressLike =
    networkPath || (host !== '' && (dotted || port || qualified || (strayQualifier && /^[\p{L}\p{M}\p{N}_-]+$/u.test(host))))
  if (!addressLike) return 'words'
  const hostname = browseHost(body)
  // Browse cannot open a host followed by a space (`example.com /path`), nor a network-path reference (it reads
  // `https:////host` as having no host): address-like but malformed.
  if (!hostname || strayQualifier || networkPath) return 'malformed'
  // Browse (open-site.ts) refuses control characters and backslashes, which URL parsing would silently drop.
  if (/[\x00-\x1f\x7f\\]/.test(body)) return 'malformed'
  if (hostname.includes('.') || port) return first === body && cut === first.length && !port ? 'host' : 'address'
  return qualified ? 'address' : 'words'
}

/** Whether the kind is offered Open (and, for a schemeless or web link, Browse). */
export const isAddressKind = (kind: InputKind) => kind === 'link' || kind === 'address' || kind === 'host'
/** Whether the kind may reach Seed Search. */
export const isSearchedKind = (kind: InputKind) => kind === 'host' || kind === 'words'
