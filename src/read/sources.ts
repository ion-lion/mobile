import {recentVisits, saveRecent} from './recents'
// pkg:read — the sources app.contract's read resources ask. `epoch` is bumped by pull to refresh: a new epoch drops
// the module caches for that server, so the next answer is fresh (the old one stays on screen while it loads).
import type {Bookmark, BookmarkCheck} from './bookmarks'
import {parseSeedAddress} from './address'
import {exportSources} from './export-source'
import {openSite} from './open-site'
import type {Sources} from '../../app.contract.d.ts'
import {mediaUrl, nativeViewHref} from './ids'
import {fetchDocPage, forgetAll, loadAuthors, loadBookmarkChanges, loadDirectory, loadInteractions, type DocPage} from './load'
import {loadProfileList} from './profile-lists'
import {loadPageDetails} from './page-details'
import {explorePassageRuns, loadExploreResults} from './explore'
import {loadSearchGo} from './search-go'
import {loadSpaceIdentity, saveSpaceIdentity} from './space-identity'
import {signerFor} from '../identity/index'
import {readStageArtwork, resolveArtworkForSave} from './space-artwork'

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

// Only the current visit's request is shared, including when it is covered and then revealed.
// Once a new visit or epoch asks, neither a settled answer nor a late in-flight answer can fill it.
let currentDoc: {token: string; server: string; ref: string; epoch: number; page: Promise<DocPage>} | undefined

const readSources: Partial<Sources> = {
  ...exportSources,
  readSpaceIdentity: ([server, uid]) => uid
    ? loadSpaceIdentity(server, uid)
    : Promise.resolve({name: '', logo: '', favicon: '', cover: '', error: ''}),

  readStageArtwork,
  readSaveSpaceIdentity: async ([server, uid, signer, baseline, draft, now, visit], store, storage) => {
    const mark = {server, uid, name: '', icon: ''}
    try {
      if (!uid || uid !== signer || !signerFor(store, signer)) {
        return {visit, mark, ok: false, error: 'Only the space owner can edit these settings.'}
      }
      const resolved = {...draft}
      for (const field of ['logo', 'favicon', 'cover'] as const) {
        if (draft[field] !== baseline[field]) resolved[field] = await resolveArtworkForSave(storage, server, field, draft[field])
      }
      const reply = await saveSpaceIdentity(store, server, uid, signer, baseline, resolved, now)
      if (reply.ok) {
        const live = await loadSpaceIdentity(server, uid)
        if (!live.error) {
          mark.name = live.name
          mark.icon = mediaUrl(server, live.favicon || live.logo, 'S')
        }
      }
      return {visit, mark, ...reply}
    } catch (e) {
      return {visit, mark, ok: false, error: e instanceof Error ? e.message : 'Could not save space identity.'}
    }
  },
  readRecentVisits: (_args, store) => recentVisits(store),
  readSaveRecent: ([kind, url, server, title], store) => saveRecent(store, kind, url, server, title),
  readOpenSite: async ([input, asWeb]) => {
    const reply = openSite(input, asWeb)
    if (asWeb || reply.error) return {...reply, nativeHref: '', origin: ''}
    const url = reply.url.startsWith('@site:')
      ? reply.url.slice(6)
      : reply.url
    const parsed = parseSeedAddress(url)
    const origin = parsed.kind === 'seed' ? parsed.source.origin : parsed.kind === 'invalid' ? null : parsed.origin
    return {url, error: '', origin: origin ?? '', nativeHref: nativeViewHref(url) ?? ''}
  },
  // WORKAROUND (Exact): the web build's server render (host/web-js/build.mjs `main-server.js`)
  // installs no reserved `exactTime` answer, so once the app has any TS source the prerender asks the data module
  // for it and the build fails. Browser and native hosts answer `exactTime` themselves before the data module is
  // asked, so this is reached only by that prerender. The lead may move this into app.ts.
  readDocs: async ([token, server, ref, epoch]) => {
    // No covered fetches. Echo the full owner: Exact can retain the previous
    // answer while arguments change, but that answer is not a fresh load.
    if (currentDoc?.token !== token || currentDoc.server !== server || currentDoc.epoch !== epoch) currentDoc = undefined
    if (!token || !ref || !server) return {token, server, ref, epoch, pages: []}
    epochSeen(server, epoch)
    if (currentDoc?.ref !== ref) currentDoc = {token, server, ref, epoch, page: fetchDocPage(server, ref)}
    return {token, server, ref, epoch, pages: [await currentDoc.page]}
  },
  // Event destinations own their load independently of the reader trail snapshot.
  readScopedPublication: async ([token, server, ref, epoch]) => ({
    token, server, ref, epoch, pages: token && server && ref ? [await fetchDocPage(server, ref)] : [],
  }),
  readDirectory: async ([server, uid, epoch, query, cursor]) => {
    epochSeen(server, epoch)
    return loadDirectory(server, uid, query, cursor)
  },
  readAuthors: async ([server, uids, epoch]) => {
    epochSeen(server, epoch)
    return loadAuthors(server, uids)
  },
  readProfileList: async ([server, uid, view, viewer, visit, epoch, viewerServer]) => loadProfileList(server, uid, view, viewer, visit, epoch, viewerServer),
  readPageDetails: async ([server, ref, version, address, _epoch]) => loadPageDetails(server, ref, version, address),
  readInteractions: async ([server, ref, _epoch]) => loadInteractions(server, ref),
  readExplore: async ([request, server, query, scope, sort, authors, start, end, key, operator, value, cursor]) => {
    const result = await loadExploreResults(server, query, scope, sort, authors, start, end, key, operator, value, cursor)
    return {request, ...result, rows: result.rows.map(row => ({
      ...row, passageRuns: row.kind === 'Text blocks' ? explorePassageRuns(row.title, query) : [],
    }))}
  },
  readSearchGo: async ([server, query]) => loadSearchGo(server, query),
}

// The reserved-source workaround (comment above): typed outside `Sources`, which has no `exactTime` key.
export const sources = {...readSources, exactTime: async () => ({epochAtZero: 0, utcOffset: 0})} as Partial<Sources>
