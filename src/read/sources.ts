import {childAddress, childDestination} from './create-document'
import {creationAvailability, creationPermission, newCreationPublisher} from './create-document-flow'
import {uploadCreationImage} from './creation-images'
import {discardCreationDraft, keepCreationDraftWithImages, listCreationDrafts} from './creation-drafts'
import {signerFor} from '../identity'
import {recentVisits, saveRecent} from './recents'
// pkg:read — the sources app.contract's read resources ask. `epoch` is bumped by pull to refresh: a new epoch drops
// the module caches for that server, so the next answer is fresh (the old one stays on screen while it loads).
import type {Bookmark, BookmarkCheck} from './bookmarks'
import {parseSeedAddress} from './address'
import {openSite} from './open-site'
import type {Sources} from '../../app.contract.d.ts'
import {nativeViewHref} from './ids'
import {fetchDocPage, forgetAll, loadAuthors, loadBookmarkChanges, loadDirectory, loadInteractions, type DocPage} from './load'
import {loadPageDetails} from './page-details'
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

// Only the current visit's request is shared, including when it is covered and then revealed.
// Once a new visit or epoch asks, neither a settled answer nor a late in-flight answer can fill it.
let currentDoc: {token: string; server: string; ref: string; epoch: number; page: Promise<DocPage>} | undefined

const parentAt = (account: string, path: string) => ({account, path: path.split('/').filter(Boolean)})
const publishCreation = newCreationPublisher()

const readSources: Partial<Sources> = {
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
  readCreationSubmit: async ([sheet, server, signerAccount, account, path, collection, title, summary, icon, cover, manual, segment, capability, now], store, storage) => {
    const reply = await publishCreation(store, sheet, {server, signerAccount, parent: parentAt(account, path), kind: collection ? 'collection' : 'document',
      title, summary, icon, cover, manualSegment: manual ? segment : null, capability: capability || undefined, timestampMs: Math.round(now)}, async () => ({
        icon: await uploadCreationImage(storage.fs, server, icon),
        cover: await uploadCreationImage(storage.fs, server, cover),
      }))
    if (reply.status === 'published') await discardCreationDraft(storage.fs, signerAccount, sheet).catch(() => {})
    return reply
  },
  readCreationSaveDraft: async ([sheet, server, signer, account, path, collection, title, summary, icon, cover, manual, segment, now], _store, storage) => {
    try {
      await keepCreationDraftWithImages(storage.fs, signer, {id: sheet, server, signer, parent: parentAt(account, path), kind: collection ? 'collection' : 'document',
        title, summary, manualSegment: manual ? segment : null, icon: icon || null, cover: cover || null, updatedAtMs: Math.round(now)})
      return {sheet, status: 'kept', address: '', error: ''}
    } catch (error) {
      return {sheet, status: 'error', address: '', error: error instanceof Error ? error.message : 'Could not keep this draft. Try again.'}
    }
  },
  readCreationDrafts: async ([owner, signer], store, storage) => {
    const available = !!owner && !!signerFor(store, signer)
    if (!available) return {owner, available, incomplete: false, items: []}
    try {
      const {items, incomplete} = await listCreationDrafts(storage.fs, signer)
      return {owner, available, incomplete, items: items.map(({draft, title, address}) => ({
        id: draft.id, title, address: address || childAddress(draft.parent), updatedAtMs: draft.updatedAtMs,
      }))}
    } catch { return {owner, available, incomplete: true, items: []} }
  },
  readCreationReopen: async ([owner, signer, id], store, storage) => {
    try {
      if (!signerFor(store, signer)) throw new Error('This identity’s key is not on this device.')
      const {items} = await listCreationDrafts(storage.fs, signer)
      const draft = items.find(({draft}) => draft.id === id)?.draft
      if (!draft) throw new Error('This draft is no longer available.')
      const permission = await creationPermission(store, draft.server, signer, draft.parent)
      if (!permission.allowed) throw new Error('This identity can no longer write to the draft’s parent.')
      return {owner, id, ...permission, server: draft.server, account: draft.parent.account, path: draft.parent.path.join('/'),
        collection: draft.kind === 'collection', title: draft.title, summary: draft.summary, icon: draft.icon ?? '',
        cover: draft.cover ?? '', manual: draft.manualSegment !== null, segment: draft.manualSegment ?? '', error: ''}
    } catch (error) {
      return {owner, id, allowed: false, capability: '', server: '', account: '', path: '', collection: false,
        title: '', summary: '', icon: '', cover: '', manual: false, segment: '',
        error: error instanceof Error ? error.message : 'Could not open the draft. Try again.'}
    }
  },
  readCreationDiscard: async ([id, signer], store, storage) => {
    try {
      if (!signerFor(store, signer)) throw new Error('This identity’s key is not on this device.')
      await discardCreationDraft(storage.fs, signer, id)
      return {sheet: id, status: 'discarded', address: '', error: ''}
    } catch {
      return {sheet: id, status: 'error', address: '', error: 'Could not discard the draft. Try again.'}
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
  readDirectory: async ([server, uid, epoch, query, cursor]) => {
    epochSeen(server, epoch)
    return loadDirectory(server, uid, query, cursor)
  },
  readAuthors: async ([server, uids, epoch]) => {
    epochSeen(server, epoch)
    return loadAuthors(server, uids)
  },
  readPageDetails: async ([server, ref, version, address, _epoch]) => loadPageDetails(server, ref, version, address),
  readInteractions: async ([server, ref, _epoch]) => loadInteractions(server, ref),
  readSearchGo: async ([server, query]) => loadSearchGo(server, query),
}

// The reserved-source workaround (comment above): typed outside `Sources`, which has no `exactTime` key.
export const sources = {...readSources, exactTime: async () => ({epochAtZero: 0, utcOffset: 0})} as Partial<Sources>
