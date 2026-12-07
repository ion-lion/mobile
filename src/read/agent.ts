// pkg:read — public agent document metadata and optional, account-scoped runtime profile.
import {agentEndpoint, encodeAgentEnvelope, normalizeAgentServerUrl, safeAgentSecretTarget, type AgentSigner} from '../agents/envelope'
import {decode} from '../crypto/cbor'
import {parseSeedAddress} from './address'
import {api} from './client'
import {authorHref, linkTarget, refOf} from './ids'

export type AgentCard = {id: string; href: string; title: string; kind: 'tool' | 'page' | 'trigger' | 'app'}
export type AgentMount = {agentId: string; agentServerUrl: string}
export type AgentProfile = {agentProfileHref: string; agentProfileName: string}
export type AgentDocument = AgentMount & AgentProfile & {agentCards: AgentCard[]}

type Document = {account?: unknown; path?: unknown; metadata?: unknown; content?: unknown}
type ConfiguredViewer = {serverUrl: string; accountId: string; signer: AgentSigner | null; now: number}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function emptyProfile(): AgentProfile {
  return {agentProfileHref: '', agentProfileName: ''}
}

function accountDocument(link: string) {
  const address = parseSeedAddress(link)
  if (
    address.kind === 'seed' && address.source.kind === 'account' &&
    (address.target.kind === 'publication' || address.target.kind === 'resource')
  ) return {uid: address.source.uid, path: address.target.path, plain: address.rawQuery === null && !address.fragment}
  return null
}

export function runtimeUrl(value: unknown): string {
  // Unlike the settings input normalizer, reject ambiguous metadata instead of stripping selectors.
  if (typeof value !== 'string' || !/^https?:\/\/[^/]/i.test(value) || /[\s?#\\]/.test(value)) return ''
  try {
    return normalizeAgentServerUrl(value)
  } catch {
    return ''
  }
}

function samePath(a: readonly unknown[], b: readonly string[]) {
  return a.length === b.length && b.every((part, i) => part === a[i])
}

function cardKind(type: unknown): AgentCard['kind'] | undefined {
  switch (type) {
    case 'hm://hyper.media/tool': return 'tool'
    case 'hm://hyper.media/page': return 'page'
    case 'hm://hyper.media/trigger': return 'trigger'
    case 'hm://hyper.media/app': return 'app'
  }
}

export function emptyAgentDocument(): AgentDocument {
  return {agentId: '', agentServerUrl: '', ...emptyProfile(), agentCards: []}
}

/** Call with the resolved Seed identity and the full document (not block rows or a focused slice). */
export async function loadAgentDocument(
  server: string,
  uid: string,
  path: readonly string[],
  doc: Document,
): Promise<AgentDocument> {
  const agent = emptyAgentDocument()
  const metadata = record(doc.metadata)
  const queryPath = path.length ? `/${path.join('/')}` : ''
  if (metadata?.type !== 'hm://hyper.media/agent' || (doc.account !== undefined && doc.account !== uid) ||
    (doc.path !== undefined && doc.path !== queryPath)) return agent
  const id = `hm://${[uid, ...path].map(encodeURIComponent).join('/')}`
  const identity = accountDocument(id)
  if (!identity?.plain || identity.uid !== uid || !samePath(identity.path, path)) return agent
  agent.agentId = id
  agent.agentServerUrl = runtimeUrl(metadata.agentServerUrl)

  // The signed parent names the cards and their order. A directory listing can supply metadata,
  // but cannot endorse an unlisted child, change the order, or move a card outside this document.
  const listed = new Set<string>()
  for (const node of Array.isArray(doc.content) ? doc.content : []) {
    const block = record(record(node)?.block)
    if (block?.type !== 'Embed' || !block.id || record(block.attributes)?.view !== 'Card' || typeof block.link !== 'string')
      continue
    const child = accountDocument(block.link)
    if (child?.plain && child.uid === uid && child.path.length === path.length + 1 && samePath(child.path.slice(0, -1), path))
      listed.add(child.path[path.length]!)
  }
  if (!listed.size) return agent
  try {
    const response = await api(server, 'Query', {includes: [{space: uid, path: queryPath, mode: 'Children'}]})
    const cards = new Map<string, AgentCard>()
    for (const value of Array.isArray(response?.results) ? response.results : []) {
      const result = record(value)
      const childId = record(result?.id)
      const child = childId?.path
      if (!result || result.redirectInfo || (result.type !== undefined && result.type !== 'document') ||
        [2, 'PRIVATE', 'RESOURCE_VISIBILITY_PRIVATE'].includes(result.visibility as string | number) ||
        childId?.uid !== uid || !Array.isArray(child) || child.length !== path.length + 1 ||
        !samePath(child.slice(0, -1), path)) continue
      const slug = child[path.length]
      if (typeof slug !== 'string' || !listed.has(slug) || cards.has(slug)) continue
      const childMetadata = record(result.metadata)
      const kind = cardKind(childMetadata?.type)
      if (!kind) continue
      const ref = refOf(uid, [...path, slug])
      const title = typeof childMetadata?.name === 'string' && childMetadata.name.trim() ? childMetadata.name : slug
      cards.set(slug, {id: ref, href: linkTarget(`${id}/${encodeURIComponent(slug)}`, server), title, kind})
    }
    const ordered = [...listed].flatMap((slug) => cards.get(slug) ?? [])
    agent.agentCards = ['tool', 'page', 'trigger', 'app'].flatMap((kind) => ordered.filter((card) => card.kind === kind))
  } catch {
    // Optional: a failed card query does not replace the actual document with an error page.
  }
  return agent
}

function primarySigningKey(definition: Record<string, unknown> | undefined): string | undefined {
  const key = definition?.signingKey
  const value = definition?.signingKeys
  if (value !== undefined && (!Array.isArray(value) || value.some((k) => typeof k !== 'string' || !k))) return
  const keys = Array.isArray(value) ? value : []
  if (typeof key === 'string' && key && (!keys.length || keys.includes(key))) return key
  return keys[0]
}

/** Optional enrichment. Keep the result scoped to this configured server, viewer and agent ID. */
export async function loadAgentProfile(mount: AgentMount, viewer: ConfiguredViewer): Promise<AgentProfile> {
  const {agentId, agentServerUrl} = mount
  const {accountId, signer, now} = viewer
  const base = runtimeUrl(viewer.serverUrl)
  if (!accountDocument(agentId)?.plain || !base || !safeAgentSecretTarget(base) || base !== runtimeUrl(agentServerUrl) ||
    !accountId || signer?.accountId !== accountId || !Number.isFinite(now) || now <= 0) return emptyProfile()

  try {
    async function read(action: string) {
      const res = await fetch(agentEndpoint(base, 'message'), {
        method: 'POST',
        redirect: 'error',
        headers: {'Content-Type': 'application/cbor', Accept: 'application/cbor'},
        body: encodeAgentEnvelope(signer!, {_: action, agentId}, now) as BodyInit,
        exactTimeout: 15000,
      } as RequestInit)
      if (!res.ok) return
      return record(decode(new Uint8Array(await res.arrayBuffer())))
    }
    const detail = await read('GetAgent')
    const agent = record(detail?.agent)
    if (detail?._ !== 'GetAgentResponse' || agent?.id !== agentId) return emptyProfile()
    const role = agent.accessRole
    if (role !== 'owner' && role !== 'writer' && role !== 'chatter' && role !== 'reader' &&
      !(role === undefined && agent.account === accountId)) return emptyProfile()
    const definition = record(agent.definition)
    const key = primarySigningKey(definition)
    if (!key) return emptyProfile()
    const response = await read('ListSigningIdentities')
    if (response?._ !== 'ListSigningIdentitiesResponse' || !Array.isArray(response.identities)) return emptyProfile()
    const matches = response.identities.map(record).filter((item) => item?.name === key)
    const uid = matches.length === 1 ? matches[0]?.accountId : undefined
    if (typeof uid !== 'string') return emptyProfile()
    const profile = accountDocument(`hm://${uid}`)
    if (!profile?.plain || profile.uid !== uid || profile.path.length) return emptyProfile()
    return {agentProfileHref: authorHref(uid), agentProfileName: typeof matches[0]?.label === 'string' && matches[0].label.trim() ? matches[0].label : key}
  } catch {
    return emptyProfile()
  }
}
