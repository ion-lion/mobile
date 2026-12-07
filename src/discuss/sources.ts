// pkg:discuss — the sources app.contract's discuss resources and mutation ask. `epoch` (discussEpoch + readEpoch)
// drops the server's cached listings, so pull to refresh re-reads; a post drops its document's listing itself.
import type {Sources} from '../../app.contract.d.ts'
import {commentPostStore, forget, loadDiscussions, loadThreads, postComment} from './load'
import {resolveMention, searchMentions} from './mentions'
import {commentDraftForPost} from './draft'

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
  discussSearch: async ([server, account, active, query], store) =>
    active ? searchMentions(server, account, query, store) : [],
  discussResolve: async ([server, scope, raw]) => {
    const mention = await resolveMention(server, raw)
    return {scope, raw, found: !!mention, mention: mention ?? {kind: '', label: '', origin: '', icon: '', href: ''}}
  },
  discussPreparePhoto: async ([scope, path], _store, storage) => {
    const match = /^app:\/tmp\/picked\/([a-zA-Z0-9_-]+)(?:\.[a-zA-Z0-9_-]+)?$/.exec(path)
    if (!match) return {scope, path: ''}
    try {
      const out = await storage.fs.compressImage(path, `app:/tmp/picked/${match[1]}-comment.jpg`, {
        maxDimension: 2400, maxBytes: 2_000_000,
      })
      return {scope, path: out.path}
    } catch {
      return {scope, path: ''}
    }
  },
  discussPost: async ([server, account, target, parent, text, nowMs, chips, photo], store, storage) => {
    const draft = commentDraftForPost(text, chips)
    return postComment(commentPostStore(store, storage), server, account, target, parent, draft.text, nowMs, {
      mentions: draft.mentions, photo,
    })
  },
}
