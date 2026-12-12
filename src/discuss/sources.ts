// pkg:discuss — discussion read resources and the signed comment mutation.
import type {Sources} from '../../app.contract.d.ts'
import {threadRows, type Discussion, type ThreadPage} from './logic'
import {DiscussionReads, loadDiscussions, loadListedThread, loadThreads, postComment, type Listing} from './load'

type Pane = {visit: string; server: string; lists: Discussion[]; threads: ThreadPage[]}
type Visit = {reads: DiscussionReads; epoch: number; settled?: {pane: Pane; listings: Map<string, Listing>}}

export function discussionPanes(): Sources['discussPanes'] {
  const visits = new Map<string, Visit>()
  let latest = 0

  return async ([mounted, visit, server, targets, ids, epoch, listVisit, listedRef]) => {
    const request = ++latest
    for (const key of visits.keys()) if (!mounted.includes(key)) visits.delete(key)
    if (mounted.includes(visit) && server && (targets.length || ids.length)) {
      let current = visits.get(visit)
      if (!current || current.reads.server !== server || current.epoch !== epoch) {
        current = {reads: new DiscussionReads(server), epoch, settled: current?.settled}
        visits.set(visit, current)
      }
      // Read the covered pane's settled display, not its live cache (which can be mid-refresh).
      const parent = visits.get(listVisit)?.settled
      const id = ids[0]
      const listed = parent?.pane.server === server && parent.pane.lists.some(
        d => d.ref === listedRef && d.threads.some(t => t.id === id),
      ) ? parent.listings.get(listedRef) : undefined
      // After a partial retry, never resurrect rows a newer settled read removed.
      const last = current.settled?.pane.threads.find(t => t.server === server && t.ref === listedRef && t.id === id && !t.error)
      const previous = listed && id ? () => last?.comments ?? threadRows(id, listed.comments, listed.authors, server) : undefined
      const [lists, threads] = await Promise.all([
        loadDiscussions(server, targets, current.reads),
        listedRef && ids.length === 1
          ? Promise.all([loadListedThread(server, listedRef, ids[0]!, current.reads, previous)])
          : loadThreads(server, ids, current.reads),
      ])
      // Older work must never install a snapshot, even when the same pane is mounted again.
      if (request === latest) {
        // A refusal supersedes the covered list, including on subsequent disconnected retries.
        if (listed && threads.some(t => t.error)) visits.delete(listVisit)
        const listings = new Map<string, Listing>()
        for (const d of lists) {
          const data = current.reads.data.lists.get(d.ref)
          if (!d.error && data) listings.set(d.ref, data)
        }
        current.settled = {pane: {visit, server, lists, threads}, listings}
      }
    }
    return [...visits.values()].flatMap((v) => v.settled ? [v.settled.pane] : [])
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
