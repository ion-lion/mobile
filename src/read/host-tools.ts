import {parseRevisionCid} from './revision-cid'
import {parseSeedAddress} from './address'
import {api} from './client'
import {hmUrl, parseRef, refOf} from './ids'

const TOOL = 'hm://hyper.media/tool'
const FOLLOWING = 'Follows the latest version.'
const PINNED = 'Pinned to this version.'
const OLDER = 'Pinned to an earlier version. A newer one is published.'
const UNKNOWN = 'Could not check for a newer version'

export type HostToolRow = {
  url: string
  title: string
  summary: string
  origin: string
  status: string
  error: string
  latestError: boolean
  tool: boolean
}

export type HostToolRead = (server: string, ref: string, version?: string) => Promise<{ref: string; doc: any}>

function targetOf(url: string, allowRoot = false) {
  const address = parseSeedAddress(url)
  if (address.kind !== 'seed' || !('uid' in address.source) || address.rawFragment !== null) return null
  const {path, version, kind} = address.target
  const appPages = allowRoot && address.target.kind === 'view' && address.target.view.name === 'app' &&
    address.target.view.args.join('/') === 'pages' && version.kind === 'latest'
  if ((!appPages && kind !== 'publication' && kind !== 'resource') || (!allowRoot && !path.length)) return null
  return {
    ref: refOf(address.source.uid, path),
    origin: address.source.origin,
    version: version.kind === 'pinned' ? version.value : undefined,
  }
}

type ToolTarget = NonNullable<ReturnType<typeof targetOf>>

/** Top-level card embeds are the signed declarations. Embed has no target-type hint. */
export function hostToolRefs(content: unknown): string[] {
  const refs = new Map<string, string>()
  for (const node of Array.isArray(content) ? content : []) {
    const block = node?.block
    if (block?.type !== 'Embed' || block.attributes?.view !== 'Card' || typeof block.link !== 'string') continue
    const target = targetOf(block.link)
    if (target && !refs.has(target.ref)) refs.set(target.ref, block.link)
  }
  return [...refs.values()]
}

function isChild(hostRef: string, ref: string): boolean {
  const prefix = `${hostRef}/`
  return ref.startsWith(prefix) && ref.length > prefix.length && !ref.slice(prefix.length).includes('/')
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function row(url: string, metadata?: {name?: unknown; summary?: unknown; type?: unknown}): HostToolRow {
  return {
    url,
    title: text(metadata?.name) || url,
    summary: text(metadata?.summary),
    origin: '',
    status: '',
    error: '',
    latestError: false,
    tool: metadata?.type === TOOL,
  }
}

// Like the verified document read, compare head identities rather than wire order or CID base.
function versionKey(value: unknown): string {
  if (typeof value !== 'string') return ''
  try {
    return value
      .split('.')
      .map((head) => parseRevisionCid(head).toString())
      .sort()
      .join('.')
  } catch {
    return ''
  }
}

async function checkLatest(
  current: HostToolRow,
  server: string,
  target: ToolTarget,
  read: HostToolRead,
): Promise<HostToolRow> {
  try {
    const {ref, doc} = await read(server, target.ref)
    const latest = versionKey(doc?.version)
    // A redirect, a changed resource kind or missing version cannot answer this check.
    if (ref === target.ref && doc?.metadata?.type === TOOL && latest) {
      return {...current, status: versionKey(target.version) === latest ? PINNED : OLDER, latestError: false}
    }
  } catch {
    // Keep the verified pin even when the latest read fails.
  }
  return {...current, status: UNKNOWN, latestError: true}
}

async function originOf(server: string, ref: string, read: HostToolRead): Promise<string> {
  const {uid, path} = parseRef(ref)
  const parent = refOf(uid, path.slice(0, -1))
  if (parent !== uid) {
    try {
      const {doc} = await read(server, parent)
      const type = doc?.metadata?.type
      const name = text(doc?.metadata?.name)
      if (name && (type === 'hm://hyper.media/app' || type === 'hm://hyper.media/agent')) return name
    } catch {
      // Try the space name before falling back to the address.
    }
  }
  try {
    const {doc} = await read(server, uid)
    return text(doc?.metadata?.name)
  } catch {
    return ''
  }
}

async function resolveTool(
  server: string,
  hostRef: string,
  url: string,
  target: ToolTarget,
  read: HostToolRead,
  origin: typeof originOf,
): Promise<{row: HostToolRow; ref: string}> {
  const source = target.origin ?? server
  let resolved: Awaited<ReturnType<HostToolRead>>
  try {
    resolved = await read(source, target.ref, target.version)
    if (!resolved.doc) throw new Error('Could not load')
  } catch {
    const failed = {
      ...row(url),
      tool: true,
      error: 'Could not load',
      origin: isChild(hostRef, target.ref) ? '' : hmUrl(target.ref),
    }
    return {row: failed, ref: target.ref}
  }
  const current = row(url, resolved.doc.metadata)
  if (!current.tool) return {row: current, ref: resolved.ref}
  const [versionRow, location] = await Promise.all([
    target.version ? checkLatest(current, source, target, read) : {...current, status: FOLLOWING},
    isChild(hostRef, resolved.ref)
      ? ''
      : origin(source, resolved.ref, read).then((name) => name || hmUrl(resolved.ref)),
  ])
  return {row: {...versionRow, origin: location}, ref: resolved.ref}
}

export async function loadHostTool(
  server: string,
  hostRef: string,
  url: string,
  read: HostToolRead,
  retryLatestOnly?: HostToolRow,
): Promise<HostToolRow> {
  const target = targetOf(url)
  if (!target) return row(url)
  if (
    target.version &&
    retryLatestOnly?.url === url &&
    retryLatestOnly.latestError &&
    retryLatestOnly.tool &&
    !retryLatestOnly.error
  ) {
    return checkLatest(retryLatestOnly, target.origin ?? server, target, read)
  }
  return (await resolveTool(server, hostRef, url, target, read, originOf)).row
}

async function queryChildren(server: string, hostRef: string): Promise<any[]> {
  const {uid, path} = parseRef(hostRef)
  const {results} = await api(server, 'Query', {
    includes: [{space: uid, path: path.length ? `/${path.join('/')}` : '', mode: 'Children'}],
  })
  if (!Array.isArray(results)) throw new Error('Could not load the directory')
  return results
}

// A host may declare many cards. Keep ordered results without starting a request for every card at once.
async function mapToolReads<T, U>(items: T[], read: (item: T) => Promise<U>): Promise<U[]> {
  const results = new Array<U>(items.length)
  let next = 0
  await Promise.all(Array.from({length: Math.min(items.length, 6)}, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await read(items[i]!)
    }
  }))
  return results
}

export async function loadHostTools(
  server: string,
  hostRef: string,
  refs: string[],
  read: HostToolRead,
): Promise<{listed: HostToolRow[]; unlisted: HostToolRow[]; directoryError: boolean}> {
  const declared = new Map<string, {target: ToolTarget; url: string}>()
  for (const url of refs) {
    const target = targetOf(url)
    if (target && target.ref !== hostRef && !declared.has(target.ref)) declared.set(target.ref, {target, url})
  }
  const locations = new Map<string, Promise<string>>()
  const origin: typeof originOf = (source, ref, reader) => {
    const key = `${source}|${ref.slice(0, ref.lastIndexOf('/'))}`
    const cached = locations.get(key)
    if (cached) return cached
    const loading = originOf(source, ref, reader)
    locations.set(key, loading)
    return loading
  }
  const [resolved, directory] = await Promise.all([
    mapToolReads([...declared.values()], ({url, target}) => resolveTool(server, hostRef, url, target, read, origin)),
    queryChildren(server, hostRef).catch(() => null),
  ])
  const listed = resolved.filter((result) => result.row.tool)
  const memberRefs = new Set([...declared.keys(), ...listed.map((result) => result.ref)])
  const unlisted: HostToolRow[] = []
  const {uid} = parseRef(hostRef)
  for (const child of directory ?? []) {
    const {metadata, id, visibility} = child ?? {}
    if (metadata?.type !== TOOL || id?.uid !== uid || !Array.isArray(id.path)) continue
    if (visibility === 2 || visibility === 'PRIVATE' || visibility === 'RESOURCE_VISIBILITY_PRIVATE') continue
    if (!id.path.every((segment: unknown) => typeof segment === 'string' && !!segment && !segment.includes('/')))
      continue
    const ref = refOf(id.uid, id.path)
    if (!isChild(hostRef, ref) || memberRefs.has(ref)) continue
    memberRefs.add(ref)
    unlisted.push({...row(hmUrl(ref), metadata), status: FOLLOWING})
  }
  return {listed: listed.map((result) => result.row), unlisted, directoryError: directory === null}
}

/** Check the host, never the tool's origin. Historical and anonymous views fail closed. */
export async function canWriteHost(server: string, hostRef: string, account: string, historical: boolean): Promise<boolean> {
  if (!hostRef || !account || historical) return false
  const {uid, path} = parseRef(hostRef)
  if (uid === account) return true
  const target = path.length ? `/${path.join('/')}` : ''
  try {
    const reply = await api(server, 'ListCapabilities', {targetId: hmUrl(hostRef)})
    return Array.isArray(reply?.capabilities) && reply.capabilities.some((cap: any) => {
      if (cap?.delegate !== account || (cap.account && cap.account !== uid) ||
          (cap.role !== 'WRITER' && cap.role !== 'AGENT')) return false
      const scope = cap.path ?? ''
      if (typeof scope !== 'string' || (scope !== '' && !scope.startsWith('/'))) return false
      return target === scope || (!cap.noRecursive && !cap.isExact && (scope === '' || target.startsWith(`${scope}/`)))
    })
  } catch {
    return false
  }
}

/** Resolve the signed host address on either surface. A pin always selects its own declarations. */
export async function openToolHost(server: string, address: string, read: HostToolRead, shownVersion?: string) {
  const target = targetOf(address, true)
  if (!target) throw new Error('Could not load the tools host.')
  const origin = target.origin ?? server
  const {ref, doc} = await read(origin, target.ref, target.version ?? shownVersion)
  const type = doc?.metadata?.type
  const kind = type === 'hm://hyper.media/app' ? 'app' : type === 'hm://hyper.media/agent' ? 'agent' : ''
  if (!kind || !Array.isArray(doc.content)) throw new Error('Could not load the tools host.')
  return {ref, server: origin, historical: !!target.version, kind, refs: hostToolRefs(doc.content)}
}
