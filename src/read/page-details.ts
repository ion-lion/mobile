// pkg:read — Page details (Seed Browser step 3): the facts behind a Seed page's address pill. Who signed the shown
// version, which version it is out of how many, how many pages cite it and how many comments it has, and its recent
// history. Every number comes from the server; a count it did not return is -1 (shown as Unknown) with `error` set,
// never a guess.
import {api} from './client'
import {parseQuery, parseSeedAddress} from './address'
import {hmUrl, parseRef} from './ids'
import {person} from './load'

/** One version in the history strip, newest first. `n` is its position counted from the first version (1). */
export type PageVersion = {id: string; n: number; at: number; signer: string}

/** The answer of `readPageDetails`, matching app.contract's `PageDetails` shape. */
export type PageDetails = {
  ref: string
  server: string
  version: string
  signer: string
  signerUid: string
  number: number
  versions: number
  citations: number
  comments: number
  history: PageVersion[]
  address: string
  pinUrl: string
  pageUrl: string
  /** The Address row: `address` with the version mode and loaded version applied (shownAddress). */
  shown: string
  error: string
}

const empty = (ref: string, server: string, version: string, address: string): PageDetails => ({
  ref,
  server,
  version,
  address,
  signer: '',
  signerUid: '',
  number: 0,
  versions: 0,
  citations: 0,
  comments: 0,
  history: [],
  pinUrl: '',
  pageUrl: '',
  shown: '',
  error: '',
})

/**
 * The reader's exact address `address` ("hm://uid/path?…#…", as it was opened) pinned to `version`: every `v` and `l`
 * (follow latest) field is replaced by `v=<version>`, matched by the decoded key as the reader's parser does, while
 * the block or text range and every other field keep their spelling. Only a document (a publication, as the reader's own
 * parser reads the address, so `%3A`-encoded views count as views) has a pinned form this reader can open: any other
 * target, such as App Pages, gets no pin link ('').
 */
export function pinAddress(address: string, version: string): string {
  const hash = address.indexOf('#')
  const fragment = hash < 0 ? '' : address.slice(hash)
  const head = hash < 0 ? address : address.slice(0, hash)
  const q = head.indexOf('?')
  const base = q < 0 ? head : head.slice(0, q)
  const parsed = parseSeedAddress(address)
  if (parsed.kind === 'seed' && parsed.target.kind !== 'publication') return ''
  // An address the parser refuses (such as a placeholder version) is still checked for a view by its decoded segments.
  const isView = (s: string) => {
    try {
      return decodeURIComponent(s).startsWith(':')
    } catch {
      return true
    }
  }
  if (parsed.kind !== 'seed' && base.slice('hm://'.length).split('/').some(isView)) return ''
  let fields: string[]
  try {
    fields = parseQuery(q < 0 ? null : head.slice(q + 1))
      .filter((f) => f.raw !== '' && f.key !== 'v' && f.key !== 'l')
      .map((f) => f.raw)
  } catch {
    return ''
  }
  return `${base}?${[`v=${encodeURIComponent(version)}`, ...fields].join('&')}${fragment}`
}

/**
 * The Address row for the reader's exact address `address` with `version` loaded, following the parsed version mode:
 * a pinned address (a `v` and no `l`) is shown as written; one that follows latest (no `v`, or `v` with `l`) shows the
 * version actually loaded, its `v` replaced and its `l` kept. The block or range and every other field keep their
 * spelling. A view (App Pages) opens only at latest and is shown as written.
 */
export function shownAddress(address: string, version: string): string {
  const parsed = parseSeedAddress(address)
  if (!version || (parsed.kind === 'seed' && parsed.target.kind !== 'publication')) return address
  const hash = address.indexOf('#')
  const fragment = hash < 0 ? '' : address.slice(hash)
  const head = hash < 0 ? address : address.slice(0, hash)
  const q = head.indexOf('?')
  const base = q < 0 ? head : head.slice(0, q)
  let fields: {key: string; raw: string}[]
  try {
    fields = parseQuery(q < 0 ? null : head.slice(q + 1)).filter((f) => f.raw !== '')
  } catch {
    return address
  }
  const pinned = fields.some((f) => f.key === 'v') && !fields.some((f) => f.key === 'l')
  if (pinned) return address
  const rest = fields.filter((f) => f.key !== 'v').map((f) => f.raw)
  return `${base}?${[`v=${encodeURIComponent(version)}`, ...rest].join('&')}${fragment}`
}

type Change = {id?: string; author?: string; deps?: string[]; createTime?: string}

/** Orders changes oldest first by following `deps`, falling back to time for changes with equal depth. */
export function orderChanges(changes: Change[]): Change[] {
  const byId = new Map(changes.filter((c) => c.id).map((c) => [c.id as string, c]))
  const depth = new Map<string, number>()
  const depthOf = (id: string, seen: Set<string>): number => {
    const hit = depth.get(id)
    if (hit !== undefined) return hit
    if (seen.has(id)) return 0
    seen.add(id)
    const deps = (byId.get(id)?.deps ?? []).filter((d) => byId.has(d))
    const d = deps.length ? 1 + Math.max(...deps.map((p) => depthOf(p, seen))) : 0
    depth.set(id, d)
    return d
  }
  const time = (c: Change) => Date.parse(c.createTime ?? '') || 0
  return [...byId.values()].sort(
    (a, b) => depthOf(a.id as string, new Set()) - depthOf(b.id as string, new Set()) || time(a) - time(b),
  )
}

/**
 * Loads Page details for the document `ref` ("uid/path") on `server` at `version` (the version the reader shows; a
 * compound version names several heads, and the newest of them is the one counted). `address` is the exact hm:// address
 * the reader opened, with its block or text range; the pin link is derived from it, else from `ref` alone.
 */
export async function loadPageDetails(
  server: string,
  ref: string,
  version: string,
  address = '',
): Promise<PageDetails> {
  const out = empty(ref, server, version, address)
  if (!ref) return out
  const {uid, path} = parseRef(ref)
  const id = hmUrl(ref)
  const [changes, summary] = await Promise.allSettled([
    api(server, 'ListChanges', {targetId: id}),
    api(server, 'InteractionSummary', {
      id: {id, uid, path, version: null, blockRef: null, blockRange: null, hostname: null, scheme: null, latest: true},
    }),
  ])
  const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : -1)
  out.citations = summary.status === 'fulfilled' ? count(summary.value?.citations) : -1
  out.comments = summary.status === 'fulfilled' ? count(summary.value?.comments) : -1
  if (changes.status === 'fulfilled') {
    const ordered = orderChanges(Array.isArray(changes.value?.changes) ? changes.value.changes : [])
    out.versions = ordered.length
    const heads = version.split('.').filter(Boolean)
    const shown = ordered.map((c, i) => ({c, n: i + 1})).filter(({c}) => heads.includes(c.id as string))
    const current = shown.length ? shown[shown.length - 1] : null
    out.number = current?.n ?? 0
    const signers = new Map<string, string>()
    const nameOf = async (who: string) => {
      if (!signers.has(who)) signers.set(who, (await person(server, who)).name)
      return signers.get(who) as string
    }
    // A compound version has several heads: every distinct signer of them is shown, newest first, so the sheet's
    // "Signed by" never attributes the whole version to one of them.
    // When the history lacks a head, or a head lacks its author, the known names are not the whole answer: the
    // sheet says so rather than presenting the subset as complete.
    const headAuthors = [...new Set(shown.map(({c}) => c.author ?? '').filter(Boolean).reverse())]
    const partial = shown.length < heads.length || shown.some(({c}) => !c.author)
    if (headAuthors.length) {
      out.signerUid = headAuthors[0]!
      const names = (await Promise.all(headAuthors.map(nameOf))).join(', ')
      out.signer = partial ? `${names}, and signers not in the loaded history` : names
    } else if (partial && heads.length) out.signer = 'Not in the loaded history'
    const recent = ordered
      .map((c, i) => ({c, n: i + 1}))
      .slice(-8)
      .reverse()
    out.history = []
    for (const {c, n} of recent)
      out.history.push({
        id: c.id as string,
        n,
        at: Date.parse(c.createTime ?? '') || 0,
        signer: c.author ? await nameOf(c.author) : '',
      })
  }
  if (out.citations < 0 || out.comments < 0 || changes.status === 'rejected')
    out.error = 'Some details of this page could not be loaded.'
  const gateway = `${server.replace(/\/+$/, '')}/hm/`
  out.pageUrl = `${gateway}${[uid, ...path].map(encodeURIComponent).join('/')}`
  out.shown = shownAddress(address || hmUrl(ref), version)
  const pin = version ? pinAddress(address || hmUrl(ref), version) : ''
  if (pin) out.pinUrl = `${gateway}${pin.slice('hm://'.length)}`
  return out
}
