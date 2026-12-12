import {recentVisits, saveRecent} from './recents'
// pkg:read — the sources app.contract's read resources ask. `epoch` is bumped by pull to refresh: a new epoch drops
// the module caches for that server, so the next answer is fresh (the old one stays on screen while it loads).
import type {Bookmark, BookmarkCheck} from './bookmarks'
import {parseSeedAddress} from './address'
import {exportSources} from './export-source'
import {loadAppSettings, saveAppSettings, type AppSettingsPage, type AppSettingsTarget} from './app-settings'
import {openSite} from './open-site'
import type {Sources} from '../../app.contract.d.ts'
import {nativeViewHref} from './ids'
import {fetchDocPage, forgetAll, loadAuthors, loadBookmarkChanges, loadDirectory, loadInteractions, type DocPage} from './load'
import {loadPeople, searchPeople, grantWriter} from './people'
import {loadProfileList} from './profile-lists'
import {loadPageDetails} from './page-details'
import {explorePassageRuns, loadExploreResults} from './explore'
import {loadSearchGo} from './search-go'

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

function settingsTarget(key: string): AppSettingsTarget {
  const [server, appId, version, pin, account] = key.split('|')
  if (!server || !appId || !version || !['live', 'pinned'].includes(pin)) throw new Error('Reload the app before editing.')
  return {server, appId, version, pinned: pin === 'pinned', account}
}
function settingsView(target: string, signer: string, page?: AppSettingsPage, error = '') {
  const missing = page?.requirements.missing
  return {
    target, signer, error, name: page?.name ?? '', summary: page?.summary ?? '',
    base: page?.canEdit ? JSON.stringify(page.base) : '', canEdit: page?.canEdit ?? false,
    accessReason: page?.accessReason ?? '', host: page?.requirements.host ?? 'unknown',
    complete: page?.requirements.complete ?? false, missingPublic: missing?.public ?? [],
    missingPrivate: missing?.private ?? [], privateKnown: missing?.private != null,
    publicRows: page?.rows.public ?? [], privateRows: page?.rows.private ?? [],
  }
}
function settingsError(e: unknown) {
  return e instanceof Error ? e.message : 'Could not read or publish app settings.'
}

// Only the current visit's request is shared, including when it is covered and then revealed.
// Once a new visit or epoch asks, neither a settled answer nor a late in-flight answer can fill it.
let currentDoc: {token: string; server: string; ref: string; epoch: number; page: Promise<DocPage>} | undefined

// readPeopleList observes currentAccount even when the sheet is closed. Rotating this ticket on
// identity changes lets an in-flight grant abort *before* POST, including a switch away and back.
let peopleActor = {uid: ''}
const readSources: Partial<Sources> = {
  ...exportSources,
  readAppSettingsData: async ([target, signer, _epoch, now], store) => {
    if (!target) return settingsView('', '')
    try {
      return settingsView(target, signer, await loadAppSettings(store, settingsTarget(target), now))
    } catch (e) {
      return settingsView(target, signer, undefined, settingsError(e))
    }
  },
  readAppSettingsPublish: async ([target, signer, base, name, summary, publicRows, privateRows, now], store) => {
    try {
      const result = await saveAppSettings(store, settingsTarget(target), JSON.parse(base), {
        name, summary, rows: {public: publicRows, private: privateRows},
      }, now)
      return {target, error: '', version: result.version, page: result.page ? settingsView(target, signer, result.page) : null}
    } catch (e) {
      return {target, error: settingsError(e), version: '', page: null}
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
  readPeopleList: async ([token, server, ref, revision, activeUid]) => {
    if (peopleActor.uid !== activeUid) peopleActor = {uid: activeUid}
    const empty = {token, activeUid, revision, rows: [], count: -1, ownerUid: '', scope: '', error: ''}
    if (!token) return empty
    try { return {token, activeUid, revision, ...await loadPeople(server, ref), error: ''} }
    catch { return {...empty, error: 'Could not load people'} }
  },
  readPeopleSearch: async ([visit, server, ref, activeUid, query]) => {
    const empty = {visit, query, rows: [], invalid: false, error: ''}
    if (!visit || !query.trim()) return empty
    try { return {visit, query, ...await searchPeople(server, ref, activeUid, query), error: ''} }
    catch { return {...empty, error: 'Could not search people'} }
  },
  readWriterAccess: async ([checkOnly, token, visit, server, ref, activeUid, uid, now], store) => {
    // Echo the confirmed selection: closing the sheet or switching accounts invalidates presentation,
    // even when the old publication itself has already reached the server.
    const target = {token, visit, uid}
    if (!checkOnly) {
      const actor = peopleActor
      const stillActive = () => peopleActor === actor && actor.uid === activeUid
      return {...target, ...await grantWriter(store, server, ref, activeUid, uid, now, stillActive)}
    }
    try {
      const list = await loadPeople(server, ref)
      if (list.ownerUid !== activeUid) return {...target, status: 'failed', error: 'Owner changed'}
      const granted = list.rows.some(row => row.uid === uid && row.role === 'Writer')
      return {...target, status: granted ? 'granted' : 'absent', error: ''}
    } catch {
      return {...target, status: 'uncertain', error: 'Could not check access'}
    }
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
