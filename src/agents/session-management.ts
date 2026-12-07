import type {Wire} from './model'
import {normalizeAgentServerUrl} from './envelope'

export function accessRole(agent: Wire | undefined, agentId: string, account: string): string {
  if (!account || !agentId || agent?.id !== agentId) return ''
  if (agent.accessRole === undefined && agent.account === account) return 'owner'
  return ['owner', 'writer', 'chatter', 'reader'].includes(agent.accessRole) ? agent.accessRole : ''
}

export function sessionMetadata(session: Wire, definition: Wire): string {
  const model = session.modelOverride?.model ?? definition.model
  const effort = session.thoroughness ?? definition.thoroughness
  return [typeof model === 'string' ? model : '', ({quick: 'Quick', normal: 'Normal', deep: 'Deep'} as Record<string, string>)[effort]].filter(Boolean).join(' · ')
}

// Mounted agents are addressed by their document; legacy ids are local to an agent service.
export function sessionLink(base: string, agentId: string, sessionId: string, gateway: string): string {
  try {
    const host = new URL(gateway)
    if (!['https:', 'http:'].includes(host.protocol) || host.username || host.password || !sessionId || !agentId) return ''
    const server = normalizeAgentServerUrl(base)
    const id = encodeURIComponent(sessionId)
    if (agentId.startsWith('hm://')) {
      const parts = agentId.slice(5).split('/')
      if (parts.length < 2 || /[?#]/.test(agentId) || parts.some(p => !p || ['.', '..'].includes(decodeURIComponent(p)))) return ''
      return `${host.origin}/hm/${parts.map(p => encodeURIComponent(decodeURIComponent(p))).join('/')}/:session/${id}`
    }
    return `${host.origin}/hm/agents/session/${id}?server=${encodeURIComponent(server)}&agent=${encodeURIComponent(agentId)}`
  } catch {
    return ''
  }
}

// Never echo arbitrary server messages: they can contain a title, prompt or other private data.
export function safeReason(error: unknown): string {
  const msg = error instanceof Error ? error.message : ''
  if (/forbidden|denied|permission|access is required|not authorized|HTTP 40[13]/i.test(msg)) return 'Permission denied.'
  if (/not found|no such session|HTTP 404/i.test(msg)) return 'Session not found.'
  return 'The server did not confirm the request. Try again.'
}
