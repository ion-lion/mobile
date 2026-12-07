import {recentVisits, saveRecent} from './recents'
// pkg:read — the sources app.contract's read resources ask. `epoch` is bumped by pull to refresh: a new epoch drops
// the module caches for that server, so the next answer is fresh (the old one stays on screen while it loads).
import type {Bookmark, BookmarkCheck} from './bookmarks'
import {parseSeedAddress} from './address'
import {loadAppSettings, saveAppSettings, type AppSettingsPage, type AppSettingsTarget} from './app-settings'
import {openSite} from './open-site'
import type {Sources} from '../../app.contract.d.ts'
import {nativeViewHref} from './ids'
import {forgetAll, loadAuthors, loadBookmarkChanges, loadDirectory, loadDocs} from './load'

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

const readSources: Partial<Sources> = {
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

// The reserved-source workaround (comment above): typed outside `Sources`, which has no `exactTime` key.
export const sources = {...readSources, exactTime: async () => ({epochAtZero: 0, utcOffset: 0})} as Partial<Sources>
