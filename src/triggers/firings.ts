type RecordValue = Record<string, unknown>

function record(value: unknown): RecordValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : undefined
}

const statuses = new Map([
  ['created', 'Started a session'],
  ['running', 'Running'],
  ['succeeded', 'Succeeded'],
  ['failed', 'Failed'],
  ['error', 'Failed'],
  ['delivered', 'Delivered'],
  ['no-listener', 'Nobody listening'],
  ['escalated', 'Escalated'],
])

type FiringTarget = {kind: 'call' | 'session'; id: string}
export type TriggerFiring = {
  id: string
  label: string
  failed: boolean
  summary: string
  createdAt: number
  target?: FiringTarget
}

export type TriggerHistory = {state: 'ready'; firings: TriggerFiring[]} | {state: 'unavailable'}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Project the signed ListHostTriggers reply for one signed document, without retaining runtime secrets. */
export function triggerHistory(reply: unknown, hostId: string, documentId: string): TriggerHistory {
  const host = record(reply)
  if (
    !hostId ||
    !documentId ||
    host?._ !== 'ListHostTriggersResponse' ||
    host.hostId !== hostId ||
    host.active !== true ||
    !Array.isArray(host.triggers) ||
    !Array.isArray(host.errors)
  ) {
    return {state: 'unavailable'}
  }
  if (host.errors.some((entry) => record(entry)?.documentId === documentId)) return {state: 'unavailable'}
  const matches = host.triggers.map(record).filter((entry) => record(entry?.trigger)?.documentId === documentId)
  const raw = matches[0]?.firings
  if (matches.length !== 1 || !Array.isArray(raw) || raw.length > 25) return {state: 'unavailable'}

  const firings: TriggerFiring[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    const entry = record(value)
    const id = text(entry?.id)
    const createdAt = entry?.createdAt
    if (!id || seen.has(id) || typeof createdAt !== 'number' || !Number.isFinite(new Date(createdAt).getTime())) {
      return {state: 'unavailable'}
    }
    seen.add(id)
    const status = text(entry?.status)
    const failed = status === 'error' || status === 'failed'
    const callId = text(entry?.toolCallId)
    const sessionId = text(entry?.sessionId)
    const target: FiringTarget | undefined = callId
      ? {kind: 'call', id: callId}
      : sessionId
        ? {kind: 'session', id: sessionId}
        : undefined
    firings.push({
      id,
      label: statuses.get(status) ?? 'Status unavailable',
      failed,
      // Runtime exceptions can include credentials or tool inputs. Project only the server's activity summary.
      summary: text(entry?.activitySummary) || (failed ? 'The firing failed.' : ''),
      createdAt,
      ...(target ? {target} : {}),
    })
  }
  return {state: 'ready', firings: firings.sort((a, b) => b.createdAt - a.createdAt)}
}
