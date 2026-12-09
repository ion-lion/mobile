import {loadContactNames, publishContactName, searchPeople} from '../contacts/load'
import {recentVisits, saveRecent} from './recents'
// pkg:read — the sources app.contract's read resources ask. `epoch` is bumped by pull to refresh: a new epoch drops
// the module caches for that server, so the next answer is fresh (the old one stays on screen while it loads).
import type {Bookmark, BookmarkCheck} from './bookmarks'
import {parseSeedAddress} from './address'
import {openSite} from './open-site'
import type {Sources} from '../../app.contract.d.ts'
import {mediaUrl, nativeViewHref} from './ids'
import {forgetAll, loadAuthors, loadBookmarkChanges, loadDirectory, loadDocs, loadMentionLabels} from './load'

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
  readMentionLabels: async ([server, ref, labels, key]) => ({key, rows: await loadMentionLabels(server, ref, labels)}),
  readLoadContactNames: async ([server, owner]) => {
    try {
      const labels = new Map<string, string>()
      for (const row of await loadContactNames(server, owner)) {
        if (row.name && !labels.has(row.subject)) labels.set(row.subject, row.name)
      }
      return {server, owner, labels: [...labels].map(([uid, name]) => ({uid, name})), error: ''}
    } catch {
      return {server, owner, labels: [], error: 'Could not load contact names.'}
    }
  },
  readPeopleSearch: async ([server, owner, query, revision, visit, labels]) => {
    const aliases = new Map(labels.map(({uid, name}) => [uid, name]))
    const reply = {server, owner, revision, visit, error: ''}
    const rows = new Map(labels.filter(l => l.name.toLowerCase().includes(query.toLowerCase()))
      .map(l => [l.uid, {...l, icon: ''}]))
    try {
      for (const hit of await searchPeople(server, owner, query)) {
        rows.set(hit.uid, {uid: hit.uid, name: aliases.get(hit.uid) || hit.name || 'Unnamed person',
          icon: mediaUrl(server, hit.icon, 'S')})
      }
      return {...reply, rows: [...rows.values()]}
    } catch {
      return {...reply, rows: [...rows.values()], error: 'Could not search the server. Try again.'}
    }
  },
  readWriteContactName: async ([server, owner, subject, name, nowMs, visit], store) => {
    const result = await publishContactName(store, server, owner, subject, name, nowMs)
    return {visit, ok: result.ok, error: result.ok ? '' : 'Could not save contact name. Try again.'}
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
