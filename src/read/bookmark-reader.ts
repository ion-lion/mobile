import {spaceMarkKey} from './space-mark-key'
import {
  bookmarkRef,
  bookmarkAcknowledgement,
  bookmarkCount,
  bookmarkExamples,
  bookmarkKind,
  bookmarkRecord,
  type Bookmark,
  type BookmarkSnapshot,
} from './bookmarks'
import type {Sources, Storage, Result} from '../../app.contract.d.ts'
import {hmUrl, mediaUrl, nativeViewHref, shortId} from './ids'
import {api} from './client'
import {threadHref} from '../discuss/logic'
import {loadBookmarkChanges, person} from './load'
import {readBookmarkChanges} from './sources'
import {parseSeedAddress} from './address'

/** What part of a Seed page a bookmark keeps, by the address grammar: a block or range, a pinned version, or the
 * page itself (""). `?v=…&l` follows the latest, so it is not a fixed version. Web addresses are never scoped. */
export function bookmarkScope(url: string): '' | 'block' | 'version' {
  if (!url.startsWith('hm://')) return ''
  const address = parseSeedAddress(url)
  if (address.kind !== 'seed') return ''
  if (address.fragment) return 'block'
  return 'version' in address.target && address.target.version.kind === 'pinned' ? 'version' : ''
}

export function bookmarkShelf(owner: string, saved: Bookmark[], hidden: string[], contexts: Context[] = []) {
  const origins = new Map(contexts.map(c => [c.url, c.server]))
  const hiddenUrls = new Set(hidden)
  const savedUrls = new Set(saved.map((item) => item.url))
  const items = [...saved, ...bookmarkExamples.filter((item) => !savedUrls.has(item.url) && !hiddenUrls.has(item.url))]
  return {
    owner,
    items: items.flatMap((input) => {
      const item = bookmarkRecord(input)
      if (!item || item.url !== input.url) return []
      const kind = bookmarkKind(item)
      return [
        {
          url: item.url,
          title: item.title ?? '',
          kind,
          identityKey: kind === 'Doc' ? spaceMarkKey(item.url, origins.get(item.url) ?? '') : '',
          // A Seed address names an account, not a place: show its short id until the site's name arrives.
          origin: item.url.startsWith('hm://') ? shortId(new URL(item.url).host) : new URL(item.url).host,
          site: '',
          icon: '',
          siteId: item.url.startsWith('hm://') ? new URL(item.url).host : '',
          scope: bookmarkScope(item.url),
          example: !savedUrls.has(item.url),
          count: 0,
          countLabel: '',
          changedAt: 0,
        },
      ]
    }),
  }
}

type SiteMark = {name: string; icon: string}
const siteMarks = new Map<string, SiteMark>()
const siteMarksInFlight = new Map<string, Promise<SiteMark | null>>()
/** At most this many sites are looked up per shelf, four at a time; the rest keep their short id. */
const MARK_LIMIT = 24
const MARK_WORKERS = 4

/** A Seed space's mark, once per server and account even while several shelves ask (in-flight lookups are shared). */
function siteMark(server: string, uid: string): Promise<SiteMark | null> {
  const key = `${server}|${uid}`
  const hit = siteMarks.get(key)
  if (hit) return Promise.resolve(hit)
  let pending = siteMarksInFlight.get(key)
  if (!pending) {
    pending = lookupSiteMark(server, uid, key).finally(() => siteMarksInFlight.delete(key))
    siteMarksInFlight.set(key, pending)
  }
  return pending
}

/** Its home document's name and icon (a site's), else its account profile's. Null when unnamed. */
async function lookupSiteMark(server: string, uid: string, key: string): Promise<SiteMark | null> {
  const home = await api(server, 'ResourceMetadata', {id: hmUrl(uid)}).catch(() => null)
  let name = String(home?.metadata?.name ?? '').trim()
  let icon = mediaUrl(server, home?.metadata?.icon, 'S')
  if (!name || !icon) {
    const profile = await person(server, uid).catch(() => null)
    if (!name && profile && profile.name !== profile.shortId) name = profile.name
    if (!icon && profile) icon = profile.avatar
  }
  if (!name) return null
  const mark = {name, icon}
  siteMarks.set(key, mark)
  return mark
}

/** Names and icons for the shelf's Seed sites. A separate source from the counts, so a slow site never holds back
 * a finished count; each mark replaces only its own bookmarks' short id. */
async function bookmarkMarks(server: string, uids: string[]) {
  const unique = [...new Set(uids)].slice(0, MARK_LIMIT)
  const queue = [...unique]
  const marks: {uid: string; name: string; icon: string}[] = []
  async function worker() {
    for (let uid = queue.shift(); uid !== undefined; uid = queue.shift()) {
      const mark = await siteMark(server, uid).catch(() => null)
      if (mark) marks.push({uid, ...mark})
    }
  }
  await Promise.all(Array.from({length: Math.min(MARK_WORKERS, queue.length)}, worker))
  return {server, uids: unique, marks: unique.flatMap((uid) => marks.filter((m) => m.uid === uid))}
}

async function bookmarkCounts(
  server: string,
  owner: string,
  items: Bookmark[],
  seen: (BookmarkSnapshot & {url: string})[],
  epoch: number,
  rows: Result<'readBookmarkShelf'>['items'],
) {
  const results = await readBookmarkChanges([server, items, epoch])
  const baseline = new Map(seen.map((s) => [s.url, s]))
  const checks = new Map(results.map((r) => [r.url, r]))
  return {
    server,
    owner,
    epoch,
    // Only a bookmark that was actually compared counts: a successful check AND a baseline to compare it with. One
    // saved while offline has no baseline (until it is opened and acknowledged), so it never makes "Nothing new" true.
    checked: results.filter((r) => r.ok && baseline.has(r.url)).length,
    items: rows.map((item) => {
      const s = baseline.get(item.url),
        r = checks.get(item.url)
      const count = bookmarkCount(item, s, r)
      if (!count || !s || !r) return item
      const comments = Math.max(0, r.comments - s.comments)
      const label = [
        comments && `${comments} new comment${comments === 1 ? '' : 's'}`,
        count > comments && 'new version',
      ]
        .filter(Boolean)
        .join(', ')
      return {...item, count, countLabel: label, changedAt: r.changeTime}
    }),
  }
}

// These are existing native screens, not conversions of other view terms to a nearby screen.
function existingDetail(item: Bookmark): string | null {
  if (item.commentId && item.url === `hm://${item.commentId}` && /^[^/]+\/[A-Za-z0-9]+$/.test(item.commentId))
    return `${threadHref(item.commentId)}?bookmark=${encodeURIComponent(item.url)}`
  return nativeViewHref(item.url)
}

type Seen = BookmarkSnapshot & {url: string}
type Context = {url: string; server: string}
type Bucket = {owner: string; items: Bookmark[]; seen: Seen[]; hidden: string[]; contexts?: Context[]}

function lookupOrigin(server: unknown): server is string {
  if (typeof server !== 'string') return false
  try {
    const url = new URL(server)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === server
  } catch {
    return false
  }
}
const FILE = 'app:/data/bookmarks-v1.json'
async function load(storage: Storage): Promise<Bucket[]> {
  let bytes
  try {
    bytes = await storage.fs.readFile(FILE)
  } catch (e) {
    if ((e as {code?: string}).code === 'ENOENT') return []
    throw e
  }
  const buckets = JSON.parse(new TextDecoder().decode(bytes))
  if (!Array.isArray(buckets)) throw new Error('Invalid bookmarks file')
  return buckets
}
const emptyBucket = (owner: string): Bucket => ({owner, items: [], seen: [], hidden: []})

export const bookmarkSources: Partial<Sources> = {
  readBookmarkShelf: async ([owner], _store, storage) => {
    const bucket = (await load(storage)).find((b) => b.owner === owner) ?? emptyBucket(owner)
    const visible = bookmarkShelf(owner, bucket.items, bucket.hidden, bucket.contexts)
    return {
      ...visible,
      contexts: (bucket.contexts ?? []).filter((c) => lookupOrigin(c.server)),
      details: bucket.items.flatMap((item) => {
        const href = existingDetail(item)
        return href ? [{url: item.url, href}] : []
      }),
      // Only reader opens acknowledge a count; a native discussion or directory screen never would.
      eligible: bucket.items
        .filter((b) => bookmarkRef(b) && !existingDetail(b))
        .map((b) => ({url: b.url, title: b.title ?? ''})),
      seen: bucket.seen,
      saved: bucket.items.map((b) => b.url),
      // The Seed accounts whose names and icons draw the shelf's marks (readBookmarkMarks).
      sites: [...new Set(visible.items.flatMap((item) => (item.siteId ? [item.siteId] : [])))],
    }
  },
  readBookmarkCounts: ([server, owner, items, seen, epoch, rows]) =>
    bookmarkCounts(server, owner, items, seen, epoch, rows),
  readBookmarkMarks: ([server, uids]) => bookmarkMarks(server, uids),
  // One queued mutation serializes read/modify/write across owners, including deletion of an identity.
  readBookmarkWrite: async (
    [server, owner, op, url, title, version, comments, changeTime, commentId, targetUrl, authorAccountId],
    _store,
    storage,
  ) => {
    const buckets = await load(storage)
    const bucket = buckets.find((b) => b.owner === owner) ?? emptyBucket(owner)
    const rest = buckets.filter((b) => b.owner !== owner)
    if (op !== 'forget-owner') {
      const item = bookmarkRecord(commentId ? {url, title, commentId, targetUrl, authorAccountId} : {url, title})
      if (!item || item.url !== url) throw new Error('Invalid bookmark address')
      const existed = bucket.items.some((b) => b.url === url)
      if (op === 'remove' || (op === 'toggle' && existed)) {
        bucket.items = bucket.items.filter((b) => b.url !== url)
        bucket.seen = bucket.seen.filter((b) => b.url !== url)
        bucket.contexts = (bucket.contexts ?? []).filter((c) => c.url !== url)
        if (bookmarkExamples.some((b) => b.url === url) && !bucket.hidden.includes(url)) bucket.hidden.push(url)
      } else if (op === 'toggle' || (op === 'ack' && existed)) {
        if (op === 'toggle') {
          bucket.items.unshift(item)
          if (url.startsWith('hm://') && lookupOrigin(server)) {
            bucket.contexts = (bucket.contexts ?? []).filter((c) => c.url !== url).concat({url, server})
          }
        }
        // A directory row has no loaded discussion. Take a single metadata baseline on add;
        // never fabricate zero comments, and never delay removal on a network request.
        const query = new URL(url).searchParams
        const fixed = query.has('v') && !query.has('l')
        if (!fixed && op === 'toggle' && bookmarkRef(item) && (!version || comments < 0 || !changeTime)) {
          const [r] = await loadBookmarkChanges(server, [item])
          if (r?.ok) {
            version = r.version
            comments = r.comments
            changeTime = r.changeTime
          }
        }
        if (bookmarkRef(item)) {
          const loaded = version && comments >= 0 && changeTime > 0 ? {version, comments, changeTime} : null
          // A reopened page may have a cached discussion list while the shelf has
          // already seen fresher metadata. Acknowledge against the same endpoint
          // as the badge, only after the exact saved page rendered successfully.
          const [latest] = fixed || op === 'ack' ? await loadBookmarkChanges(server, [item]) : []
          const checked = latest?.ok && latest.url === url
            ? {version: latest.version, comments: latest.comments, changeTime: latest.changeTime}
            : null
          const baseline = bookmarkAcknowledgement(
            item,
            fixed ? {version, comments, changeTime} : op === 'ack' ? (loaded && checked) : loaded,
            latest,
          )
          if (baseline) bucket.seen = bucket.seen.filter((b) => b.url !== url).concat({url, ...baseline})
        }
      }
      rest.push(bucket)
    }
    await storage.fs.atomicWriteFile(FILE, new TextEncoder().encode(JSON.stringify(rest)))
    return {ok: true}
  },
}
