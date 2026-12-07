// pkg:discuss — the sources app.contract's discuss resources and mutation ask. `epoch` (discussEpoch + readEpoch)
// drops the server's cached listings, so pull to refresh re-reads; a post drops its document's listing itself.
import type {Sources} from '../../app.contract.d.ts'
import {forget, loadDiscussions, loadThreads, postComment} from './load'
import {hmUrl} from '../read/ids'
import {loadDoc} from '../read/load'
import {discardCommentDraft, getCommentDraft, listCommentDrafts, saveCommentDraft} from './local-drafts'

const blankDraft = {target: '', title: '', server: '', text: '', updatedAtMs: 0, revision: ''}

const epochs = new Map<string, number>()
function epochSeen(server: string, epoch: number) {
  if (epoch !== (epochs.get(server) ?? 0)) {
    forget(server)
  }
  epochs.set(server, epoch)
}

export const sources: Partial<Sources> = {
  discussList: async ([server, targets, epoch]) => {
    epochSeen(server, epoch)
    return loadDiscussions(server, targets)
  },
  discussThreadList: async ([server, ids, epoch]) => {
    epochSeen(server, epoch)
    return loadThreads(server, ids)
  },
  discussPost: async ([server, account, target, parent, text, nowMs], store) =>
    postComment(store, server, account, target, parent, text, nowMs),
  discussDraftRead: async ([owner, target, visit], _store, storage) => {
    const empty = {owner, visit, draft: blankDraft, error: ''}
    if (!owner || !target || !visit) return empty
    try {
      return {...empty, draft: await getCommentDraft(storage.fs, owner, target) ?? blankDraft}
    } catch {
      return {...empty, error: 'Could not load this comment draft.'}
    }
  },
  discussDraftList: async ([owner, visit], _store, storage) => {
    if (!owner || !visit) return {owner, visit, items: [], incomplete: false}
    try {
      const list = await listCommentDrafts(storage.fs, owner)
      return {...list, visit, items: list.items.filter((item) => item.text.trim() !== '')}
    } catch {
      return {owner, visit, items: [], incomplete: true}
    }
  },
  discussDraftSave: async ([owner, target, title, server, text, now, visit, edit], _store, storage) => {
    try {
      const draft = await saveCommentDraft(storage.fs, owner, {target, title, server, text, updatedAtMs: now})
      return {visit, edit, revision: draft.revision, error: ''}
    } catch {
      return {visit, edit, revision: '', error: 'Could not save this comment draft on this device.'}
    }
  },
  discussDraftDiscard: async ([owner, target, revision, visit], _store, storage) => {
    try {
      return {visit, target, status: await discardCommentDraft(storage.fs, owner, target, revision)}
    } catch {
      return {visit, target, status: 'failed'}
    }
  },
  discussDraftOpen: async ([server, target, visit]) => {
    const url = hmUrl(target)
    const page = await loadDoc(server, url)
    const found = page.path ? `${page.uid}/${page.path}` : page.uid
    return {visit, url, error: !page.error && found === target ? '' : 'Could not open draft.'}
  },
  discussDraftPost: async ([server, owner, target, text, revision, now, visit], store, storage) => {
    const reply = await postComment(store, server, owner, target, '', text, now)
    let cleanupError = ''
    if (reply.ok) {
      try {
        await discardCommentDraft(storage.fs, owner, target, revision)
      } catch {
        cleanupError = 'Comment posted, but its local draft could not be removed.'
      }
    }
    return {...reply, owner, visit, cleanupError}
  },
}
