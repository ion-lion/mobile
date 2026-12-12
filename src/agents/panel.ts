/** Presentation model for the ordinary Agents panel, separate from contextual Ask. */
export type PanelAgent = {id: string; server: string; name: string}
export type Reply = {messageAt?: number; messageFrom?: string}

export const agentSpace = (id: string) => /^hm:\/\/([^/?#]+)/.exec(id)?.[1] ?? ''
export const agentKey = (server: string, id: string) => JSON.stringify([server, id])
export const seenKey = (account: string, server: string, id: string) => JSON.stringify([account, server, id])

export function groupPanelAgents<T extends PanelAgent>(
  agents: readonly T[],
  currentSpace: string,
  titles: ReadonlyMap<string, string>,
) {
  const bySpace = new Map<string, T[]>()
  for (const agent of agents) {
    const space = agentSpace(agent.id)
    const rows = bySpace.get(space)
    if (rows) rows.push(agent)
    else bySpace.set(space, [agent])
  }
  const groups = Array.from(bySpace, ([space, rows]) => ({
    key: space || 'shared',
    title: space ? titles.get(space)?.trim() || 'Unnamed space' : 'Shared with you',
    current: !!space && space === currentSpace,
    shared: !space,
    rows,
  }))
  return groups.sort((a, b) =>
    Number(a.shared) - Number(b.shared) || Number(b.current) - Number(a.current) ||
    a.title.localeCompare(b.title) || a.key.localeCompare(b.key),
  )
}

export function recordSeen(seen: Map<string, number>, key: string, visibleAt: number) {
  if (!Number.isFinite(visibleAt) || visibleAt <= (seen.get(key) ?? 0)) return false
  seen.set(key, visibleAt)
  return true
}

export function replyUnread(reply: Reply | undefined, seenAt: number) {
  return reply?.messageFrom === 'agent' && typeof reply.messageAt === 'number' &&
    Number.isFinite(reply.messageAt) && reply.messageAt > seenAt
}

export function chatActivity(status: string, toolBusy: boolean, unread: boolean) {
  if (toolBusy) return 'Running a tool'
  if (status === 'streaming' || status === 'running' || status === 'queued') return 'Working'
  if (status === 'error' || status === 'failed') return 'Error'
  return unread ? 'New reply' : ''
}
