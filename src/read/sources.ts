import {recentVisits, saveRecent} from './recents'
// pkg:read — the sources app.contract's read resources ask. `epoch` is bumped by pull to refresh: a new epoch drops
// the module caches for that server, so the next answer is fresh (the old one stays on screen while it loads).
import type {Bookmark, BookmarkCheck} from './bookmarks'
import {parseSeedAddress} from './address'
import {readAppRuntime as probeAppRuntime, type AppRuntime, type AppRuntimeArgs} from './app-runtime'
import {loadSearchGo} from './search-go'
import {openSite} from './open-site'
import type {Sources} from '../../app.contract.d.ts'
import {nativeViewHref, parseRef} from './ids'
import {forgetAll, loadAuthors, loadBookmarkChanges, loadDirectory, loadDocs, spaceEnvironment} from './load'

const epochs = new Map<string, number>()
function epochSeen(server: string, epoch: number) {
  if (epoch !== (epochs.get(server) ?? 0)) {
    forgetAll(server)
  }
  epochs.set(server, epoch)
}

// One current-owner bookmark resource. Exact keys its answer by all three arguments. A new
// request also cancels queued lookups; let already-started GETs drain before using their slots.
let bookmarkGeneration = 0
let bookmarkDrain = Promise.resolve()
export function readBookmarkChanges([server, refs, _epoch]: [string, Bookmark[], number]): Promise<BookmarkCheck[]> {
  const generation = ++bookmarkGeneration
  const current = () => generation === bookmarkGeneration
  const batch = bookmarkDrain.then(() => (current() ? loadBookmarkChanges(server, refs, current) : []))
  bookmarkDrain = batch.then(
    () => {},
    () => {},
  )
  return batch
}

const readSources: Partial<Sources> = {
  readRecentVisits: (_args, store) => recentVisits(store),
  readSaveRecent: ([kind, url, server, title], store) => saveRecent(store, kind, url, server, title),
  readSearchGo: async ([server, draft, revision]) => ({...(await loadSearchGo(server, draft)), revision}),
  readOpenSite: async ([input, asWeb]) => {
    const reply = openSite(input, asWeb)
    if (asWeb || reply.error) return {...reply, nativeHref: '', origin: ''}
    const url = reply.url.startsWith('@site:')
      ? `https://${reply.url.slice(6)}`
      : reply.url.replace(/^[a-z]+:/i, (scheme) => scheme.toLowerCase())
    const parsed = parseSeedAddress(url)
    const origin = parsed.kind === 'seed' ? parsed.source.origin : parsed.kind === 'invalid' ? null : parsed.origin
    return {url, error: '', origin: origin ?? '', nativeHref: nativeViewHref(url) ?? ''}
  },
  // WORKAROUND (Exact): the web build's server render (host/web-js/build.mjs `main-server.js`)
  // installs no reserved `exactTime` answer, so once the app has any TS source the prerender asks the data module
  // for it and the build fails. Browser and native hosts answer `exactTime` themselves before the data module is
  // asked, so this is reached only by that prerender. The lead may move this into app.ts.
  readDocs: async ([server, refs, epoch]) => {
    epochSeen(server, epoch)
    return loadDocs(server, refs)
  },
  readDirectory: async ([server, uid, epoch]) => {
    epochSeen(server, epoch)
    return loadDirectory(server, uid)
  },
  readAuthors: async ([server, uids, epoch]) => {
    epochSeen(server, epoch)
    return loadAuthors(server, uids)
  },
}

// Checking a runtime is a separate resource so a slow/missing server never delays the signed reader.
export async function readAppRuntime([ref, override, missing, required, epoch, server]: [
  ...AppRuntimeArgs,
  string,
  string, // Exact appends the trail scope.
]): Promise<AppRuntime> {
  if (!ref) return {status: 'Not running', server: '', missingNames: []}
  try {
    const environment = override || (await spaceEnvironment(server, parseRef(ref.replace(/^hm:\/\//, '')).uid))
    return await probeAppRuntime([ref, environment, missing, required, epoch])
  } catch {
    return {status: 'Not reachable', server: '', missingNames: missing}
  }
}

// Exact's reserved workaround and the runtime source are typed separately until the generated contract names them.
const extraReadSources = {readAppRuntime, exactTime: async () => ({epochAtZero: 0, utcOffset: 0})}
export const sources = {...readSources, ...extraReadSources} satisfies Partial<Sources>
