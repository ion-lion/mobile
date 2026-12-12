import {importPublisher} from './import-publisher'
import {preparePickedImport} from './import-picked'
import {prepareWebImport} from './import-web'
import {createImportSessions} from './import-session'
import type {SecretStore} from '../identity'
import {childAddress, childDestination} from './create-document'
import {creationAvailability, creationPermission, newCreationPublisher} from './create-document-flow'
import {keepCreationImage, uploadCreationImage} from './creation-images'
import {keepCreationDraft} from './creation-drafts'
import {recentVisits, saveRecent} from './recents'
// pkg:read — the sources app.contract's read resources ask. `epoch` is bumped by pull to refresh: a new epoch drops
// the module caches for that server, so the next answer is fresh (the old one stays on screen while it loads).
import type {Bookmark, BookmarkCheck} from './bookmarks'
import {parseSeedAddress} from './address'
import {openSite} from './open-site'
import type {Sources} from '../../app.contract.d.ts'
import {nativeViewHref} from './ids'
import {fetchDocPage, forgetAll, loadAuthors, loadBookmarkChanges, loadDirectory, type DocPage} from './load'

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

const parentAt = (account: string, path: string) => ({account, path: path.split('/').filter(Boolean)})
const publishCreation = newCreationPublisher()
const importTarget = (server: string, account: string, path: string, signer: string) => ({server, ...parentAt(account, path), signer})
let importIdentity: {account: string; store: SecretStore} | undefined
let importTime = 0
// Keep release affordances off until the authenticated preview and guarded write
// are verified against the deployed server and native host.
const allowWebImport = false
const allowOverwrite = false
const importPort = importPublisher(() => importIdentity, () => ++importTime)
const importSessions = createImportSessions(importPort, {allowOverwrite})

const readSources: Partial<Sources> = {
  readImportIdentity: ([account], store) => {
    importIdentity = {account, store}
    return {account}
  },
  readImportStatus: ([visit, server, uid, path, signer, _step]) => {
    const job = visit && importSessions.get(importTarget(server, uid, path, signer))
    return job ? {...job.sheet(), visit, webAvailable: allowWebImport} : {visit, webAvailable: allowWebImport, phase: 'source', destination: '', sourceName: '',
      wordpressSite: '', wordpressPosts: 0, wordpressPages: 0, wordpressAuthors: 0, isWordpress: false,
      overwriteAvailable: false, overwrite: false, rows: [], skipped: [], completed: 0, total: 0,
      published: [], unattempted: [], error: ''}
  },
  readImportCommand: async ([server, uid, path, signer, command, kind, handle, now], _store, storage) => {
    const target = importTarget(server, uid, path, signer)
    if (command === 'dismiss') {
      importSessions.get(target)?.dismiss()
      return {ok: true}
    }
    if (!signer || importIdentity?.account !== signer || (command === 'web' && !allowWebImport) ||
        (command === 'overwrite' && !allowOverwrite)) return {ok: false}
    const job = (command === 'prepare' || command === 'web') ? importSessions.open(target) : importSessions.get(target)
    if (!job) return {ok: false}
    if (command === 'prepare' && (kind === 'file' || kind === 'folder' || kind === 'wxr')) {
      await job.prepare(() => preparePickedImport(storage.fs, kind, handle))
    }
    if (command === 'web') await job.prepare(async () => {
      if (!await importPort.authorize(target)) throw new Error('You cannot import to this page with the current identity.')
      return prepareWebImport(server, handle)
    })
    if (command === 'overwrite') await job.setOverwrite(kind === 'on')
    if (command === 'confirm') {
      importTime = Math.max(importTime, Math.floor(now))
      await job.confirm()
    }
    if (command === 'retry') await job.retryRemaining()
    return {ok: true}
  },
  readCreationPermission: async ([owner, server, signer, account, path], store) => {
    if (!owner) return {owner, allowed: false, capability: ''}
    try {
      return {owner, ...await creationPermission(store, server, signer, parentAt(account, path))}
    } catch {
      return {owner, allowed: false, capability: ''}
    }
  },
  readCreationAddress: async ([key, server, account, path, title, manual, segment]) => {
    const parent = parentAt(account, path)
    const chosen = manual ? segment : null
    const destination = key ? childDestination(parent, title, chosen) : null
    const address = destination ? childAddress(destination) : ''
    if (!destination || !title.trim()) return {key, address, status: 'invalid'}
    try {
      const result = await creationAvailability(server, parent, title, chosen)
      return {key, address, status: result.status}
    } catch {
      return {key, address, status: 'error'}
    }
  },
  readCreationSubmit: ([sheet, server, signerAccount, account, path, collection, title, summary, icon, cover, manual, segment, capability, now], store, storage) =>
    publishCreation(store, sheet, {server, signerAccount, parent: parentAt(account, path), kind: collection ? 'collection' : 'document',
      title, summary, icon, cover, manualSegment: manual ? segment : null, capability: capability || undefined, timestampMs: Math.round(now)}, async () => ({
        icon: await uploadCreationImage(storage.fs, server, icon),
        cover: await uploadCreationImage(storage.fs, server, cover),
      })),
  readCreationSaveDraft: async ([sheet, server, signer, account, path, collection, title, summary, icon, cover, manual, segment, now], _store, storage) => {
    try {
      const keptIcon = await keepCreationImage(storage.fs, icon, sheet, 'icon')
      const keptCover = await keepCreationImage(storage.fs, cover, sheet, 'cover')
      await keepCreationDraft(storage.fs, signer, {id: sheet, server, signer, parent: parentAt(account, path), kind: collection ? 'collection' : 'document',
        title, summary, manualSegment: manual ? segment : null, icon: keptIcon, cover: keptCover, updatedAtMs: Math.round(now)})
      return {sheet, status: 'kept', address: '', error: ''}
    } catch (error) {
      return {sheet, status: 'error', address: '', error: error instanceof Error ? error.message : 'Could not keep this draft. Try again.'}
    }
  },
  readRecentVisits: (_args, store) => recentVisits(store),
  readSaveRecent: ([kind, url, server, title], store) => saveRecent(store, kind, url, server, title),
  readOpenSite: async ([input, asWeb]) => {
    const reply = openSite(input, asWeb)
    if (asWeb || reply.error) return {...reply, nativeHref: '', origin: ''}
    const url = reply.url.startsWith('@site:')
      ? reply.url.slice(6)
      : reply.url.replace(/^[a-z]+:/i, (scheme) => scheme.toLowerCase())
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
