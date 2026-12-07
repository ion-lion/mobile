// pkg:discuss — the sources app.contract's discuss resources and mutation ask. `epoch` (discussEpoch + readEpoch)
// drops the server's cached listings, so pull to refresh re-reads; a post drops its document's listing itself.
import type {Sources} from '../../app.contract.d.ts'
import type {Discussion, ThreadPage} from './logic'
import {forget, loadDiscussions, loadThreads, postComment} from './load'

const epochs = new Map<string, number>()
function epochSeen(server: string, epoch: number) {
  if (epoch !== (epochs.get(server) ?? 0)) {
    forget(server)
  }
  epochs.set(server, epoch)
}

// One display snapshot per mounted visit, never a source of network targets. A request that
// finishes after a newer navigation/refresh must not overwrite that visit's newer snapshot.
type Pane = {visit: string; server: string; lists: Discussion[]; threads: ThreadPage[]}
const settled = new Map<string, Pane>()
let latest = 0

export const sources: Partial<Sources> = {
  discussPanes: async ([mounted, visit, server, targets, ids, epoch]) => {
    const request = ++latest
    for (const key of settled.keys()) if (!mounted.includes(key)) settled.delete(key)
    epochSeen(server, epoch)
    const [lists, threads] = await Promise.all([loadDiscussions(server, targets), loadThreads(server, ids)])
    if (request === latest && mounted.includes(visit) && (lists.length || threads.length)) {
      settled.set(visit, {visit, server, lists, threads})
    }
    return [...settled.values()]
  },
  discussPost: async ([server, account, target, parent, text, nowMs], store) =>
    postComment(store, server, account, target, parent, text, nowMs),
}
