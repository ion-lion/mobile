// pkg:read — What typed text in Search and go is, decided once and used everywhere: by the Search request
// (search-go.ts), by the submission path (open-site.ts), and by the sheet's view, which reads it from the readSearch
// answer (search-go.contract's sgKind mirrors it only for the instant before that answer arrives).

/**
 * The kind of typed text:
 * - `link`: it has a scheme (`https://…`, `hm:…`), even with spaces in it. Opened (and refused if invalid), never searched.
 * - `address`: a schemeless host with something after it: a path (even a bare `/`), a non-empty query or fragment, or a
 *   port (`example.com/a b?x#y`, `localhost:4790/page`, `intranet/`, `bücher/katalog`, `intranet?q=1`, `wiki#intro`).
 *   The host may be internationalized; spaces may follow it. Opened, never searched.
 * - `host`: a bare dotted host (`hyper.media`): offered to open, and also searched as words.
 * - `words`: everything else, including a word ending in `?` or `#`. Searched.
 * - `''`: nothing typed.
 */
export type InputKind = '' | 'link' | 'address' | 'host' | 'words'

/** Classifies trimmed typed text; see InputKind. */
export function inputKind(input: string): InputKind {
  const value = input.trim()
  if (!value) return ''
  if (value.includes('://') || value.toLowerCase().startsWith('hm:')) return 'link'
  const cut = Math.min(...['/', '?', '#'].map((c) => value.indexOf(c)).filter((i) => i >= 0), value.length)
  const host = value.slice(0, cut)
  if (host === '' || /\s/.test(host)) return 'words'
  if (host.includes('.') || host.includes(':')) return cut === value.length && !host.includes(':') ? 'host' : 'address'
  // A single-label host: followed by a path (a `/`, even with nothing after it), or by a non-empty query or fragment.
  // A bare trailing `?` or `#` ends a word ("what?", "c#").
  const qualified = value[cut] === '/' || cut < value.length - 1
  if (cut < value.length && qualified && /^[\p{L}\p{N}_-]+$/u.test(host)) return 'address'
  return 'words'
}

/** Whether the kind is offered Open (and, for a schemeless or web link, Browse). */
export const isAddressKind = (kind: InputKind) => kind === 'link' || kind === 'address' || kind === 'host'
/** Whether the kind may reach Seed Search. */
export const isSearchedKind = (kind: InputKind) => kind === 'host' || kind === 'words'
