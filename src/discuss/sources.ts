// pkg:discuss — the sources app.contract's discuss resources and mutation ask. `epoch` (discussEpoch + readEpoch)
// drops the server's cached listings, so pull to refresh re-reads; a post drops its document's listing itself.
import {signerFor} from '../identity/index'
import type {Sources} from '../../app.contract.d.ts'
import {forget, loadDiscussions, loadThreads, postComment, loadCommentForEdit, loadCommentHistory, changeComment} from './load'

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
}

// Overlay reads do no I/O unless a sheet actually requests a body. A fresh request
// token also distinguishes two visits to the same comment across Cancel/Retry.
export const revisionSources: Partial<Sources> = {
  // Only the IDs leave the secret store. A mismatched local key is not ownership;
  // changeComment rechecks the signer after its live read, just before signing.
  discussUsableKeys: ([ids], store) => ({ids: ids.filter(id => signerFor(store, id) !== null)}),
  discussRevisionRead: async ([server, id, kind, request]) => {
    const empty = {request, text: '', version: '', versions: [], error: ''}
    if (!id || !server) return empty
    if (kind === 'edit') {
      const {text, version, error} = await loadCommentForEdit(server, id)
      return {...empty, text, version, error}
    }
    if (kind === 'history') {
      const {versions, error} = await loadCommentHistory(server, id)
      return {...empty, versions, error}
    }
    return empty
  },
  discussChange: async ([server, id, version, kind, text, nowMs], store) => {
    if (kind !== 'edit' && kind !== 'delete') return {ok: false, error: 'Unknown comment action.', value: ''}
    return changeComment(store, server, id, version, kind === 'edit' ? {kind, text} : {kind}, nowMs)
  },
}
