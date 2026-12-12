import type {Sources} from '../../app.contract.d.ts'

const GATEWAY = 'https://hyper.media'
const LEGACY_PATH = '/hm/agents/session/'
const MOUNTED_VIEW = '/:session/'
const UID = /^z[1-9A-HJ-NP-Za-km-z]+$/
const CONTROL = /[\u0000-\u001f\u007f]/

function validId(value: string): boolean {
  return value.trim() !== '' && !CONTROL.test(value)
}

function validSessionId(value: string): boolean {
  return validId(value) && value !== '.' && value !== '..'
}

/** Canonical IDs use the mounted document path verbatim (like desktop routeToUrl). */
function mountedPath(agentId: string): string | null {
  const match = /^hm:\/\/([^/?#]+)(\/[^?#]+)$/.exec(agentId)
  if (!match || !UID.test(match[1]!)) return null
  const path = match[2]!
  if (path.includes('\\') || CONTROL.test(path)) return null
  return path.slice(1).split('/').every((segment) => {
    const decoded = decodeURIComponent(segment)
    return validSessionId(decoded) && !decoded.includes('/') && !decoded.includes('\\')
  }) ? agentId.slice(5) : null
}

function serverBase(value: string): string | null {
  const match = /^https?:\/\/([^/?#]+)([^?#]*)$/i.exec(value)
  if (!match || match[1]!.includes('@') || /\s|\\/.test(value)) return null
  try {
    const url = new URL(value)
    return url.href.replace(/\/+$/, '')
  } catch {
    return null
  }
}

/** Desktop-compatible HTTPS conversation URL, without any event fragment. Empty if unavailable. */
export function buildAgentSessionUrl(server: string, agentId: string, sessionId: string): string {
  try {
    if (!validId(agentId) || !validSessionId(sessionId)) return ''
    const session = encodeURIComponent(sessionId)
    if (agentId.startsWith('hm://')) {
      const path = mountedPath(agentId)
      return path ? `${GATEWAY}/hm/${path}${MOUNTED_VIEW}${session}` : ''
    }
    return serverBase(server)
      ? `${GATEWAY}${LEGACY_PATH}${session}?server=${encodeURIComponent(server)}&agent=${encodeURIComponent(agentId)}`
      : ''
  } catch {
    return ''
  }
}

/** The caller supplies a canonical, fragment-free session URL and a persisted event ID. */
export function appendAgentEvent(sessionLink: string, eventId: string): string {
  if (!sessionLink || sessionLink.includes('#') || !validId(eventId)) return ''
  try {
    return `${sessionLink}#event=${encodeURIComponent(eventId)}`
  } catch {
    return ''
  }
}

export type AgentSessionLink = {agentId: string; sessionId: string; server: string; targetEvent: string}

/** Parse desktop HTTPS links, their Exact host locations, or mounted hm:// URLs.
 * `server` is a discriminator, not a connection instruction; mounted links omit it.
 */
export function parseAgentSessionUrl(input: string): AgentSessionLink | null {
  try {
    const value = input.trim()
    if (CONTROL.test(value) || value.includes('\\')) return null
    const match = /^(?:(https?:\/\/[^/?#]+)|(hm:\/\/))?([^?#]+)(\?[^#]*)?(#.*)?$/i.exec(value)
    if (!match) return null
    const [, web, hm, address, query = '', hash = ''] = match
    if (web && !serverBase(web)) return null
    if (hm ? address!.startsWith('/') : !address!.startsWith('/hm/')) return null
    const path = hm ? `/hm/${address}` : address!
    const params = new URLSearchParams(query)
    let sessionId: string
    let agentId: string
    let server = ''
    if (path.startsWith(LEGACY_PATH) && !hm && !path.slice(LEGACY_PATH.length).includes('/')) {
      if (params.getAll('server').length !== 1 || params.getAll('agent').length !== 1 || params.size !== 2) return null
      sessionId = decodeURIComponent(path.slice(LEGACY_PATH.length))
      // URLSearchParams is forgiving; first reject malformed percent escapes and UTF-8.
      decodeURIComponent(query)
      agentId = params.get('agent') ?? ''
      server = serverBase(params.get('server') ?? '') ?? ''
      if (!server || agentId.startsWith('hm://')) return null
    } else {
      // Mounted sessions carry no server parameter. Reject rather than honor a pasted override.
      if (query) return null
      const view = path.lastIndexOf(MOUNTED_VIEW)
      if (view < 0) return null
      const rawSession = path.slice(view + MOUNTED_VIEW.length)
      if (rawSession.includes('/')) return null
      agentId = `hm://${path.slice(4, view)}`
      if (!mountedPath(agentId)) return null
      sessionId = decodeURIComponent(rawSession)
    }
    if (!validId(agentId) || !validSessionId(sessionId)) return null
    const targetEvent = hash.startsWith('#event=') ? decodeURIComponent(hash.slice(7)) : ''
    if ((hash && !hash.startsWith('#event=')) || (hash && !validId(targetEvent))) return null
    return {agentId, sessionId, server, targetEvent}
  } catch {
    return null
  }
}

/** Pure routing policy. Never return a server from a link as a destination for signed requests. */
export function resolveAgentSessionUrl(url: string, configuredServer: string) {
  const parsed = parseAgentSessionUrl(url)
  if (!parsed) return {agentId: '', sessionId: '', targetEvent: '', error: 'This conversation link is invalid.'}
  if (parsed.server && parsed.server !== serverBase(configuredServer)) {
    return {agentId: '', sessionId: '', targetEvent: '', error: 'This conversation belongs to a different agent server.'}
  }
  return {agentId: parsed.agentId, sessionId: parsed.sessionId, targetEvent: parsed.targetEvent, error: ''}
}

export const agentLinkSources: Partial<Sources> = {
  agentsResolveLink: ([url, configuredServer]) => resolveAgentSessionUrl(url, configuredServer),
  agentsBuildSessionLink: ([server, agentId, sessionId]) => ({url: buildAgentSessionUrl(server, agentId, sessionId)}),
}
