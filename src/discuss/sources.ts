// pkg:discuss — discussion read resources and the signed comment mutation.
import type {Sources} from '../../app.contract.d.ts'
import type {Discussion, ThreadPage} from './logic'
import {DiscussionReads, loadDiscussions, loadThreads, postComment} from './load'

type Pane = {visit: string; server: string; lists: Discussion[]; threads: ThreadPage[]}
type Visit = {reads: DiscussionReads; epoch: number; settled?: Pane}

export function discussionPanes(): Sources['discussPanes'] {
  const visits = new Map<string, Visit>()
  let latest = 0

  return async ([mounted, visit, server, targets, ids, epoch]) => {
    const request = ++latest
    for (const key of visits.keys()) if (!mounted.includes(key)) visits.delete(key)
    if (mounted.includes(visit) && server && (targets.length || ids.length)) {
      let current = visits.get(visit)
      if (!current || current.reads.server !== server || current.epoch !== epoch) {
        current = {reads: new DiscussionReads(server), epoch, settled: current?.settled}
        visits.set(visit, current)
      }
      const [lists, threads] = await Promise.all([
        loadDiscussions(server, targets, current.reads),
        loadThreads(server, ids, current.reads),
      ])
      // Older work must never install a snapshot, even when the same pane is mounted again.
      if (request === latest) current.settled = {visit, server, lists, threads}
    }
    return [...visits.values()].flatMap((v) => v.settled ? [v.settled] : [])
  }
}

export const sources: Partial<Sources> = {
  discussPanes: discussionPanes(),
  discussPost: async ([configuredServer, readServer, account, target, parent, text, nowMs], store) => {
    // Read origins can come from content links and bookmarks. Never use one as a write destination,
    // or silently post to the configured server when the composer shows another gateway's view.
    if (!configuredServer || readServer !== configuredServer) {
      return {ok: false, error: 'This discussion is read-only on this gateway.', value: ''}
    }
    return postComment(store, configuredServer, account, target, parent, text, nowMs)
  },
}
