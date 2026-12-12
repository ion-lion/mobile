import {CID} from 'multiformats/cid'
import {
  cidFromBytes,
  createChange,
  createChangeOps,
  createVersionRef,
  principalFromEd25519,
  principalToString,
  randomBytes,
  verifyBlob,
  yieldCryptoTurn,
  type DocumentOperation,
} from '../crypto/index'
import {decode, encode} from '../crypto/cbor'
import {signerFor, type SecretStore} from '../identity/index'
import {previousProfile} from '../profile/load'
import {parseSeedAddress} from './address'
import {api} from './client'
import {hmUrl, parseRef, refOf} from './ids'
import {dateMs, fetchDocument} from './load'
import {decodeEnvelope} from './superjson'

const TOOL = 'hm://hyper.media/tool'
const HOST_TYPES = ['hm://hyper.media/app', 'hm://hyper.media/agent']
const TIMEOUT = 15000
const STALE = 'The tool listing changed. Refresh and review it before trying again.'
const UNCONFIRMED = 'The server has not confirmed this change. Retry to check the listing before publishing again.'
const OK = {error: '', stale: false}
class StaleTool extends Error {
  constructor() { super(STALE) }
}

/** Capture the host lifetime and card that were shown, not the host's moving head.
 * This allows unrelated edits to survive but rejects a replacement card with the same URL.
 * An Add has an empty card stamp; it still cannot cross a host recreation.
 */
export function toolWriteReview(doc: {genesis?: unknown; generationInfo?: {generation?: unknown}}, card?: {id?: unknown; revision?: unknown}): string {
  const genesis = headsOf(doc.genesis)
  const generation = String(doc.generationInfo?.generation)
  if (!genesis || genesis.includes('.') || !/^\d+$/.test(generation)) return ''
  if (card && (typeof card.id !== 'string' || !card.id || !headsOf(card.revision))) return ''
  return JSON.stringify([genesis, generation, card?.id ?? '', headsOf(card?.revision)])
}

type Intent = {kind: string; url: string; version: string; review: string}
type Result = {error: string; stale: boolean}
type Blob = {cid: string; data: Uint8Array}
type Node = {block: {id: string; type: string; link?: string; attributes?: Record<string, unknown>; revision?: string; text?: string; annotations?: any[]}; children?: Node[]}
type Snapshot = {version: string; genesis: string; generationInfo: {generation: number | string}; content: Node[]; updateTime?: unknown}

function targetOf(url: string) {
  const address = parseSeedAddress(url)
  if (address.kind !== 'seed' || !('uid' in address.source) || address.rawFragment !== null) return null
  const {kind, path, version} = address.target
  if ((kind !== 'publication' && kind !== 'resource') || !path.length) return null
  return {address, ref: refOf(address.source.uid, path), origin: address.source.origin, version}
}

type Target = NonNullable<ReturnType<typeof targetOf>>
function pathOf(ref: string) {
  const {path} = parseRef(ref)
  return path.length ? `/${path.join('/')}` : ''
}

function headsOf(version: unknown): string {
  if (typeof version !== 'string' || !version) return ''
  try {
    const heads = version.split('.').map((head) => CID.parse(head).toString())
    return new Set(heads).size === heads.length ? heads.sort().join('.') : ''
  } catch {
    return ''
  }
}

function publicDocument(doc: any) {
  // The document RPC omits the field on older public responses.
  return doc && [undefined, null, 0, 1, '', 'Public', 'PUBLIC', 'RESOURCE_VISIBILITY_PUBLIC'].includes(doc.visibility)
}

/** A full verified fresh read, not the cached/redirect-resolved UI page. */
async function directDocument(server: string, ref: string, version?: string) {
  const read = await fetchDocument(server, ref, version, new Set(), true)
  if (read.ref !== ref || read.doc?.account !== parseRef(ref).uid || read.doc?.path !== pathOf(ref)) {
    throw new Error('The address no longer points directly to this document.')
  }
  return read.doc
}

async function readHost(server: string, host: string): Promise<Snapshot> {
  const doc = await directDocument(server, host)
  if (!publicDocument(doc) || !HOST_TYPES.includes(doc.metadata?.type) || !headsOf(doc.version) ||
      !headsOf(doc.genesis) || doc.genesis.includes('.') || !Array.isArray(doc.content)) {
    throw new Error('This host is not a live public app or agent.')
  }
  return doc
}

function matches(doc: Snapshot, ref: string) {
  return doc.content.filter((node) => {
    const block = node?.block
    return block?.type === 'Embed' && block.attributes?.view === 'Card' && typeof block.link === 'string' &&
      targetOf(block.link)?.ref === ref
  })
}

function checkRow(doc: Snapshot, intent: Intent, target: Target): Node | undefined {
  const listed = matches(doc, target.ref)
  if (intent.kind === 'add') {
    if (listed.length) throw new StaleTool()
    return
  }
  if (listed.length !== 1 || listed[0]!.block.link !== intent.url || !listed[0]!.block.id) throw new StaleTool()
  return listed[0]
}

function isSameRow(before: Node | undefined, after: Node | undefined) {
  return before?.block.id === after?.block.id && before?.block.revision === after?.block.revision
}

function withVersion(target: Target, version?: string) {
  const fields = target.address.query.filter(({key}) => key !== 'v' && key !== 'l').map(({raw}) => raw)
  if (version) fields.push(`v=${encodeURIComponent(version)}`)
  return target.address.requested.split('?')[0] + (fields.length ? `?${fields.join('&')}` : '')
}

function authorizedCapability(cap: any, uid: string, path: string, account: string) {
  const scope = cap?.path ?? ''
  return cap?.account === uid && cap.issuer === uid && cap.delegate === account &&
    (cap.role === 'WRITER' || (cap.role === 'AGENT' && scope === '')) &&
    typeof scope === 'string' && (scope === path || (!cap.isExact && !cap.noRecursive &&
      (scope === '' || path.startsWith(`${scope}/`))))
}

async function findCapability(server: string, host: string, account: string) {
  const {uid} = parseRef(host)
  if (uid === account) return undefined
  const {capabilities} = await api(server, 'ListCapabilities', {targetId: hmUrl(host)})
  const grant = Array.isArray(capabilities) && capabilities.find((cap) => authorizedCapability(cap, uid, pathOf(host), account) && headsOf(cap.id) && !cap.id.includes('.'))
  if (!grant) throw new Error('The selected identity does not have write access to this host.')
  return grant
}

/** Access hint for the UI; the mutation checks again and verifies the grant it sends. */
export async function canWriteHostTools(store: SecretStore, server: string, host: string, account: string): Promise<boolean> {
  try {
    if (!signerFor(store, account)) return false
    await findCapability(server, host, account)
    return true
  } catch {
    return false
  }
}

async function capabilityBlob(server: string, host: string, account: string, grant: any): Promise<Blob | undefined> {
  if (!grant) return undefined
  const cid = CID.parse(grant.id)
  const res: Response = await fetch(`${server}/ipfs/${cid}`, {exactTimeout: TIMEOUT} as any)
  if (!res.ok) throw new Error('Could not load the signing permission. Try again.')
  const data = new Uint8Array(await res.arrayBuffer())
  if (!cid.equals(cidFromBytes(data)) || !verifyBlob(data)) throw new Error('The server returned a different signing permission.')
  const raw = decode<any>(data)
  const issuer = raw.signer instanceof Uint8Array ? principalToString(raw.signer) : ''
  const delegate = raw.delegate instanceof Uint8Array ? principalToString(raw.delegate) : ''
  if (raw.type !== 'Capability' || raw.audience || !authorizedCapability({
    ...grant, issuer, account: issuer, delegate, role: raw.role, path: raw.path ?? '',
  }, parseRef(host).uid, pathOf(host), account)) throw new Error('The signing permission does not cover this host.')
  // Store the original signed blob alongside the change. The daemon verifies its signature and writer rights.
  return {cid: cid.toString(), data}
}

function post(server: string, endpoint: string, body: unknown): Promise<Response> {
  return fetch(`${server}/api/${endpoint}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
    body: encode(body) as any,
    exactTimeout: TIMEOUT,
  } as any)
}

type Move = Extract<DocumentOperation, {type: 'MoveBlocks'}> & {ref?: (number | bigint)[]}
async function appendPosition(server: string, host: string, doc: Snapshot, block: {id: string; type: string; link: string; view: string}, capability?: string): Promise<Move> {
  const move: Move = {type: 'MoveBlocks', parent: '', blocks: [block.id]}
  if (!doc.content.length) return move
  const leftSibling = doc.content[doc.content.length - 1]?.block?.id
  if (!leftSibling) throw new Error('Could not determine where to add the tool.')
  // Ask the daemon for the RGA position of the last root block. Sign our own limited ops,
  // never the returned unsigned change, and never reposition the existing document body.
  const response = await post(server, 'PrepareDocumentChange', {
    account: parseRef(host).uid, path: pathOf(host), baseVersion: doc.version,
    ...(capability ? {capability} : {}),
    changes: [
      {op: {case: 'moveBlock', value: {blockId: block.id, parent: '', leftSibling}}},
      {op: {case: 'replaceBlock', value: {id: block.id, type: block.type, link: block.link, attributes: {view: block.view}}}},
    ],
  })
  if (!response.ok) throw new Error(`Could not prepare the tool insertion (${response.status}). Try again.`)
  const {unsignedChange} = decodeEnvelope(await response.json())
  const prepared = decode<any>(unsignedChange)
  const op = Array.isArray(prepared?.body?.ops) && prepared.body.ops.find((item: any) => item?.type === 'MoveBlocks')
  if (prepared?.type !== 'Change' || prepared.genesis?.toString() !== headsOf(doc.genesis) ||
      !Array.isArray(prepared.deps) || headsOf(prepared.deps.join('.')) !== headsOf(doc.version) ||
      !op || op.parent || op.blocks?.length !== 1 || op.blocks[0] !== block.id ||
      !Array.isArray(op.ref) || ![1, 3].includes(op.ref.length) || !op.ref.every((n: unknown) =>
        (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) || (typeof n === 'bigint' && n >= 0n))) {
    throw new Error('The server returned an invalid tool insertion position.')
  }
  return {...move, ref: op.ref}
}

function withLink(block: Node['block'], link: string) {
  // Document RPC attributes are nested; the native Change stores them inline.
  return {
    ...block.attributes, id: block.id, type: block.type, link,
    ...(block.text ? {text: block.text} : {}),
    ...(block.annotations?.length ? {annotations: block.annotations.map(({attributes, type, link, starts, ends}) => ({
      ...attributes, type, ...(link ? {link} : {}), ...(starts?.length ? {starts} : {}), ...(ends?.length ? {ends} : {}),
    }))} : {}),
  }
}

function sameLife(before: Snapshot, after: Snapshot) {
  return headsOf(before.genesis) === headsOf(after.genesis) &&
    String(before.generationInfo?.generation) === String(after.generationInfo?.generation)
}

type Pending = {base: Snapshot; before?: Node; rowId?: string; link?: string}
function reached(doc: Snapshot, target: Target, pending: Pending) {
  if (!sameLife(pending.base, doc)) throw new StaleTool()
  const rows = matches(doc, target.ref)
  if (pending.link === undefined) return rows.length === 0
  return rows.length === 1 && rows[0]!.block.link === pending.link &&
    (!pending.before || rows[0]!.block.id === pending.before.block.id)
}

const pendingWrites = new Map<string, Pending>()
const inFlight = new Map<string, Promise<Result>>()

async function mutate(store: SecretStore, server: string, host: string, account: string, intent: Intent, nowMs: number, key: string): Promise<Result> {
  const intentKey = JSON.stringify([key, account, intent.kind, intent.url, intent.version, intent.review])
  try {
    if (!signerFor(store, account)) throw new Error('This identity is no longer on this device.')
    const hostAddress = parseSeedAddress(hmUrl(host))
    const target = targetOf(intent.url)
    if (hostAddress.kind !== 'seed' || refOf(parseRef(host).uid, parseRef(host).path) !== host ||
        !target || target.ref === host || !['pin', 'update', 'follow', 'remove', 'add'].includes(intent.kind)) {
      throw new Error('This tool action is not available.')
    }
    const add = intent.kind === 'add'
    const remove = intent.kind === 'remove'
    const pin = intent.kind === 'pin' || intent.kind === 'update'
    if (add && (intent.url !== hmUrl(target.ref) || target.ref.slice(0, target.ref.lastIndexOf('/')) !== host)) {
      throw new Error('Only a direct public tool child can be added.')
    }
    if ((intent.kind === 'pin' && target.version.kind === 'pinned') ||
        ((intent.kind === 'update' || intent.kind === 'follow') && target.version.kind !== 'pinned')) throw new StaleTool()
    if (pin && !headsOf(intent.version)) throw new Error('The reviewed tool version is missing or invalid.')
    const link = remove ? undefined : withVersion(target, pin ? intent.version : undefined)
    if (!intent.review || (link === intent.url && !add) ||
        (intent.kind === 'update' && target.version.kind === 'pinned' &&
          headsOf(target.version.value) === headsOf(intent.version))) throw new StaleTool()

    const [initial, grant] = await Promise.all([readHost(server, host), findCapability(server, host, account)])
    const pending = pendingWrites.get(intentKey)
    if (pending && reached(initial, target, pending)) {
      pendingWrites.delete(intentKey)
      return OK
    }
    const reviewed = checkRow(initial, intent, target)
    if (toolWriteReview(initial, reviewed?.block) !== intent.review) throw new StaleTool()
    if (pending && !isSameRow(reviewed, pending.before)) throw new StaleTool()
    const [proof] = await Promise.all([
      capabilityBlob(server, host, account, grant),
      remove ? null : (async () => {
        const exact = pin ? intent.version : target.version.kind === 'pinned' ? target.version.value : undefined
        const doc = await directDocument(target.origin ?? server, target.ref, exact)
        if (!publicDocument(doc) || doc.metadata?.type !== TOOL || !headsOf(doc.version)) {
          throw new Error(add ? 'Only a direct public tool child can be added.' : 'The reviewed tool version could not be verified.')
        }
      })(),
    ])

    // If the host moves while loading history/placement, retry from fresh heads once.
    // The reviewed card must still be the same card; unrelated changes are retained.
    let base = initial
    for (let attempt = 0; attempt < 2; attempt++) {
      const row = checkRow(base, intent, target)
      if (!sameLife(initial, base) || !isSameRow(reviewed, row)) throw new StaleTool()
      let ops: DocumentOperation[]
      let rowId = row?.block.id
      if (add) {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
        // A timed-out Add can still land after retry. Use the same block ID so it cannot add twice.
        const id = pending && pending.rowId
          ? pending.rowId
          : Array.from(randomBytes(8), (byte) => alphabet[byte & 63]).join('')
        rowId = id
        const block = {id, type: 'Embed', link: link!, view: 'Card'}
        ops = [await appendPosition(server, host, base, block, proof?.cid), {type: 'ReplaceBlock', block}]
      } else if (remove) {
        if (row!.children?.length) throw new Error('This card contains nested blocks. Remove the link in the document editor.')
        ops = [{type: 'DeleteBlocks', blocks: [row!.block.id]}]
      } else {
        ops = [{type: 'ReplaceBlock', block: withLink(row!.block, link!)}]
      }
      const history = await api(server, 'ListChanges', {targetId: hmUrl(host)})
      const fresh = await readHost(server, host)
      if (!sameLife(initial, fresh) || !isSameRow(reviewed, checkRow(fresh, intent, target))) throw new StaleTool()
      if (headsOf(fresh.version) !== headsOf(base.version)) {
        base = fresh
        continue
      }
      if (headsOf(history?.latestVersion) !== headsOf(base.version)) {
        throw new Error('Could not confirm the current host history. Try again.')
      }
      let previous
      try {
        previous = previousProfile({...base, version: history.latestVersion}, history)
      } catch {
        throw new Error('The server returned incomplete host history. Try again.')
      }
      await yieldCryptoTurn()
      const identity = signerFor(store, account)
      if (!identity) throw new Error('This identity is no longer on this device.')
      const signer = {principal: principalFromEd25519(identity.publicKey), sign: async (bytes: Uint8Array) => identity.sign(bytes)}
      const lastTime = history.changes.reduce(
        (latest: number, item: {createTime?: unknown}) => Math.max(latest, dateMs(item.createTime)), dateMs(base.updateTime),
      )
      const time = Math.max(Math.round(nowMs), lastTime + 1)
      const genesis = CID.parse(previous.genesis)
      const change = await createChange(createChangeOps({
        ops, genesisCid: genesis, deps: previous.version.split('.').map((head) => CID.parse(head)),
        depth: previous.depth + 1, timestampMs: time,
      }).unsignedBytes, signer)
      const ref = await createVersionRef({
        space: parseRef(host).uid, path: pathOf(host), genesis: genesis.toString(),
        version: change.cid.toString(), generation: previous.generation, capability: proof?.cid, timestampMs: time,
      }, signer)
      const sent = {base, before: reviewed, rowId, link}
      const blobs = [...(proof ? [proof] : []), {cid: change.cid.toString(), data: change.bytes}, ...ref.blobs]
      pendingWrites.set(intentKey, sent)
      // Keep bounded, process-local memory only for acknowledgement recovery, never speculative success.
      if (pendingWrites.size > 64) pendingWrites.delete(pendingWrites.keys().next().value!)
      let response: Response | undefined
      try {
        response = await post(server, 'PublishBlobs', {blobs})
      } catch {
        // The request may have landed. Always read back before allowing retry.
      }
      if (response && !response.ok && response.status >= 400 && response.status < 500 &&
          ![408, 409, 425, 429].includes(response.status)) {
        pendingWrites.delete(intentKey)
        throw new Error(`The server refused the tool change (${response.status}). Try again.`)
      }
      const confirmed = await readHost(server, host).catch(() => null)
      if (confirmed && reached(confirmed, target, sent)) {
        pendingWrites.delete(intentKey)
        return OK
      }
      if (confirmed && !isSameRow(reviewed, checkRow(confirmed, intent, target))) throw new StaleTool()
      return {error: UNCONFIRMED, stale: false}
    }
    throw new Error('The host kept changing while loading. Try again.')
  } catch (error) {
    if (error instanceof StaleTool) pendingWrites.delete(intentKey)
    return {error: error instanceof Error ? error.message : 'Could not update the host tools.', stale: error instanceof StaleTool}
  }
}

/** Serialize host writes, even if more than one view opens the same host. */
export function writeHostTool(store: SecretStore, server: string, host: string, account: string, intent: Intent, nowMs: number): Promise<Result> {
  const origin = server.replace(/\/+$/, '')
  const key = JSON.stringify([origin, host])
  const reviewed = {...intent}
  const prior = inFlight.get(key)
  const run = async () => mutate(store, origin, host, account, reviewed, nowMs, key)
  const result = prior ? prior.then(run) : run()
  inFlight.set(key, result)
  void result.then(() => {
    if (inFlight.get(key) === result) inFlight.delete(key)
  })
  return result
}
