/** US-APPS-14 integration: construct target from the *resolved reader*, never from form text.
 * `version` is the displayed document.version even on a live route; `pinned` describes the route.
 * loadAppSettings(store, target, nowMs) returns the published editor rows and requirements.
 * Keep `page.base` unchanged for the life of the draft. On explicit Save pass the current reader
 * target separately. Retry after a refresh error must refresh, NOT repeat the publication.
 */
import {base64} from '@scure/base'
import {blake2b} from '@noble/hashes/blake2.js'
import {base58btc} from 'multiformats/bases/base58'
import {CID} from 'multiformats/cid'
import {encodeAgentEnvelope, normalizeAgentServerUrl, safeAgentSecretTarget} from '../agents/envelope'
import {cidFromBytes, verifyBlob} from '../crypto/blob'
import {decode, encode} from '../crypto/cbor'
import {createChange, createChangeOps} from '../crypto/change'
import {principalFromEd25519, yieldCryptoTurn} from '../crypto/index'
import {createVersionRef} from '../crypto/ref'
import {signerFor, type SecretStore} from '../identity/index'
import {previousProfile} from '../profile/load'
import {parseSeedAddress} from './address'
import {
  configRows,
  configSchemaChanges,
  effectiveConfigRows,
  missingConfig,
  parseConfigSchemaRef,
  readConfigSchema,
  type ConfigRows,
  type ConfigSchemas,
} from './app-config'
import {apiUrl} from './client'
import {decodeEnvelope} from './superjson'

export type AppSettingsTarget = {server: string; appId: string; version: string; pinned: boolean; account: string}
export type AppSettingsBase = AppSettingsTarget & {
  publicSchemaId: string
  privateSchemaId: string
  generation: string
  genesis: string
}
export type AppSettingsDraft = {name: string; summary: string; rows: ConfigRows}
export type AppRequirements = {
  rows: ConfigRows
  /** False if a linked document/schema was unavailable. Missing lists are then partial, never a Run clearance. */
  complete: boolean
  host: 'running' | 'stopped' | 'unknown'
  missing: {public: string[]; private: string[] | null}
}
export type AppSettingsPage = AppSettingsDraft & {
  base: AppSettingsBase
  canEdit: boolean
  accessReason: string
  requirements: AppRequirements
}
// `ok` means the server acknowledged the signed publication. `page:null` requires a read-only
// refresh. On preflight failure or unacknowledged POST, Save throws a user-safe Error; keep the draft.
export type AppSettingsReceipt = {ok: true; version: string; page: AppSettingsPage | null}

const groups = ['public', 'private'] as const
const appType = 'hm://hyper.media/app'
const toolType = 'hm://hyper.media/tool'
const scopeError = 'The app, version, or signing identity changed. Reload Settings before saving.'
const schemaError = 'The published config schema could not be verified. Reload Settings.'
const accessError = 'This identity does not have write access to this app.'
type BlobData = {cid: string; data: Uint8Array}
type WireDoc = {
  account: string
  path: string
  version: string
  genesis: string
  generationInfo?: {generation?: unknown; genesis?: string}
  visibility?: string
  metadata: Record<string, unknown>
  content?: {block?: {id?: string; type?: string; link?: string; attributes?: {view?: string}}}[]
}
function map(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x)
}

function address(link: string) {
  // Desktop also emits a bare ?l on latest-following embeds. It carries no citation.
  const a = parseSeedAddress(link.endsWith('?l') ? link.slice(0, -2) : link)
  if (
    a.kind !== 'seed' ||
    (a.source.kind !== 'account' && a.source.kind !== 'gateway') ||
    a.fragment ||
    (a.target.kind !== 'publication' && a.target.kind !== 'resource') ||
    a.query.some((q) => q.key !== 'v' && q.key !== 'l')
  )
    return null
  const {uid} = a.source
  const path = a.target.path.length ? '/' + a.target.path.join('/') : ''
  const id = `hm://${[uid, ...a.target.path].map(encodeURIComponent).join('/')}`
  return {uid, path, id, origin: a.source.origin, pin: a.target.version.kind === 'pinned' ? a.target.version.value : ''}
}
type Address = NonNullable<ReturnType<typeof address>>
function targetAddress(t: AppSettingsTarget) {
  const a = address(t.appId)
  if (!a || a.id !== t.appId || !t.version || typeof t.pinned !== 'boolean') throw new Error(scopeError)
  try {
    for (const head of t.version.split('.')) CID.parse(head)
  } catch {
    throw new Error(scopeError)
  }
  return a
}
// Reader API wire format, but redirects are not acceptable for a signing preflight.
async function api(server: string, key: string, params: Record<string, string>) {
  let res: Response
  try {
    res = await fetch(apiUrl(secureBase(server), key, params), {
      headers: {Accept: 'application/json'},
      redirect: 'error',
      credentials: 'omit',
      exactTimeout: 15000,
    } as RequestInit)
  } catch {
    throw new Error(`Could not read ${key} from the selected server.`)
  }
  if (!res.ok || res.redirected) throw new Error(`The selected server could not return ${key} (${res.status}).`)
  try {
    return decodeEnvelope(await res.json())
  } catch {
    throw new Error(`The server returned unreadable ${key} data.`)
  }
}
async function resource(server: string, a: Address, version = a.pin): Promise<WireDoc> {
  const res = await api(server, 'Resource', {id: a.id + (version ? '?v=' + version : '')})
  const doc = res?.document
  if (
    res?.type !== 'document' ||
    doc?.account !== a.uid ||
    doc.path !== a.path ||
    !map(doc.metadata) ||
    !doc.version ||
    (version && doc.version !== version)
  )
    throw new Error('The requested document could not be verified.')
  return doc
}
async function readApp(t: AppSettingsTarget, a: Address) {
  const doc = await resource(t.server, a, t.pinned ? t.version : '')
  if (doc.metadata.type !== appType || doc.version !== t.version) throw new Error(scopeError)
  return doc
}

// GetCID returns DAG-JSON: a tag-42 link or a byte string MUST NOT be re-encoded as an ordinary map.
function toIpld(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(toIpld)
  if (!map(x)) return x
  if (Object.keys(x).length === 1 && '/' in x) {
    const slash = x['/']
    if (typeof slash === 'string') return CID.parse(slash)
    if (map(slash) && typeof slash.bytes === 'string' && Object.keys(slash).length === 1) {
      return base64.decode(slash.bytes.padEnd(Math.ceil(slash.bytes.length / 4) * 4, '='))
    }
  }
  return Object.fromEntries(Object.entries(x).map(([key, value]) => [key, toIpld(value)]))
}
function freeze(value: unknown): BlobData {
  const data = encode(toIpld(value))
  return {data, cid: cidFromBytes(data).toString()}
}
async function verifiedObject(server: string, cid: string) {
  const {value} = await api(server, 'GetCID', {cid})
  const {data} = freeze(value)
  const expected = CID.parse(cid)
  // Older daemon-created capabilities often use Blake2b-256; new mobile/schema blobs use SHA2-256.
  const hash = expected.multihash.code === 0xb220 ? blake2b(data, {dkLen: 32}) : cidFromBytes(data).multihash.digest
  if (
    expected.code !== 0x71 ||
    ![0xb220, 0x12].includes(expected.multihash.code) ||
    expected.multihash.digest.length !== hash.length ||
    !hash.every((b, i) => b === expected.multihash.digest[i])
  )
    throw new Error('Blob content did not match its CID.')
  return {value, blob: {cid, data}}
}
async function resolveSchema(server: string, raw: unknown) {
  let ref = parseConfigSchemaRef(raw)
  if (ref.kind === 'none') return {schema: null, id: ''}
  if (ref.kind === 'inline') return {schema: ref.schema, id: freeze(ref.schema).cid}
  if (ref.kind === 'document') {
    const a = address(ref.url)
    if (!a) throw new Error(schemaError)
    server = a.origin ?? server
    const schemaDoc = await resource(server, a)
    ref = parseConfigSchemaRef(schemaDoc.metadata.schemaDefinition)
    if (ref.kind !== 'cid') throw new Error(schemaError)
  }
  return {schema: readConfigSchema((await verifiedObject(server, ref.cid)).value), id: ref.cid}
}
async function declarations(server: string, doc: WireDoc) {
  try {
    const [pub, priv] = await Promise.all(groups.map((g) => resolveSchema(server, doc.metadata[g + 'ConfigSchema'])))
    return {schemas: {public: pub!.schema, private: priv!.schema}, publicSchemaId: pub!.id, privateSchemaId: priv!.id}
  } catch {
    throw new Error(schemaError)
  }
}
function toolAddresses(app: Address, content: WireDoc['content']) {
  const children = new Map<string, Address>(),
    external = new Map<string, Address>()
  for (const {block} of content ?? []) {
    if (block?.type !== 'Embed' || !block.id || !block.link) continue
    const a = address(block.link)
    if (!a || !a.path || a.id === app.id) continue
    if (a.uid === app.uid && a.path.slice(0, a.path.lastIndexOf('/')) === app.path) {
      if (!children.has(a.id)) children.set(a.id, {...a, pin: ''})
    } else if (block.attributes?.view === 'Card' && !external.has(a.id)) external.set(a.id, a)
  }
  return [...children.values(), ...external.values()]
}
async function toolRequirements(t: AppSettingsTarget, a: Address, doc: WireDoc) {
  const tools: ConfigRows[] = []
  let complete = true
  const links = toolAddresses(a, doc.content)
  // Bound concurrent Resource/GetCID calls and preserve declaration precedence regardless of completion order.
  for (let i = 0; i < links.length; i += 4) {
    const batch = await Promise.all(
      links.slice(i, i + 4).map(async (link) => {
        try {
          const server = link.origin ?? t.server
          const child = await resource(server, link)
          return child.metadata.type === toolType ? configRows((await declarations(server, child)).schemas) : null
        } catch {
          complete = false
          return null
        }
      }),
    )
    for (const rows of batch) if (rows) tools.push(rows)
  }
  return {tools, complete}
}

function secureBase(raw: unknown) {
  if (typeof raw !== 'string') throw new Error('Invalid server URL.')
  const url = new URL(raw)
  if (url.username || url.password || url.search || url.hash || !safeAgentSecretTarget(raw))
    throw new Error('Invalid server URL.')
  return url.toString().replace(/\/+$/, '')
}
function environment(meta: Record<string, unknown>) {
  return meta.appEnvironmentUrl || meta.agentServerUrl || ''
}
async function hostStatus(store: SecretStore, t: AppSettingsTarget, a: Address, doc: WireDoc, nowMs: number) {
  const unknown = {host: 'unknown' as const, keys: null}
  if (t.pinned || !t.account) return unknown
  try {
    let host = environment(doc.metadata)
    if (!host) {
      const home = await resource(t.server, address(`hm://${a.uid}`)!)
      const site = secureBase(home.metadata.siteUrl)
      const res = await fetch(site + '/hm/api/config', {
        redirect: 'error',
        credentials: 'omit',
        exactTimeout: 15000,
      } as RequestInit)
      if (!res.ok) return unknown
      host = environment(await res.json())
    }
    const base = normalizeAgentServerUrl(secureBase(host))
    const url = base + (/\/hm\/api\/(apps|agents)$/.test(base) ? '/message' : '/api/message')
    const key = signerFor(store, t.account)
    if (!key) return unknown
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      exactTimeout: 15000,
      headers: {'Content-Type': 'application/cbor', Accept: 'application/cbor'},
      body: encodeAgentEnvelope(key, {_: 'GetAppRun', appId: a.id}, nowMs),
    } as unknown as RequestInit)
    if (!response.ok) return unknown
    const reply = decode<{_?: string; run?: {appId?: string; spaceUid?: string; privateConfigKeys?: unknown} | null}>(
      new Uint8Array(await response.arrayBuffer()),
    )
    if (reply?._ !== 'AppRunResponse') return unknown
    if (reply.run === null) return {host: 'stopped' as const, keys: []}
    const keys = reply.run?.privateConfigKeys
    if (
      reply.run?.appId !== a.id ||
      reply.run.spaceUid !== a.uid ||
      !Array.isArray(keys) ||
      !keys.every((k) => typeof k === 'string')
    )
      return unknown
    return {host: 'running' as const, keys: keys as string[]}
  } catch {
    return unknown
  } // Never expose host payloads/errors to the form or logs.
}

function writableDoc(doc: WireDoc) {
  // Do not silently publish a public Ref over private/unknown visibility, or fork a generation.
  const info = doc.generationInfo
  return (
    doc.visibility === 'PUBLIC' &&
    info != null &&
    (info.genesis === undefined || info.genesis === doc.genesis) &&
    typeof doc.genesis === 'string' &&
    !!doc.genesis &&
    info.generation != null &&
    /^(0|[1-9][0-9]*)$/.test(String(info.generation)) &&
    Number.isSafeInteger(Number(info.generation))
  )
}
async function writeAccess(t: AppSettingsTarget, a: Address): Promise<BlobData | null> {
  if (t.account === a.uid) return null
  const list = await api(t.server, 'ListCapabilities', {targetId: a.id})
  // Same target/delegate/role/ancestor checks as resolveCapability, not "any grant in the space".
  const grant = list?.capabilities?.find((c: any) => {
    const scope = c?.path ?? ''
    return (
      typeof c?.id === 'string' &&
      c.delegate === t.account &&
      (c.role === 'WRITER' || c.role === 'AGENT') &&
      (!c.account || c.account === a.uid) &&
      (!c.issuer || c.issuer === a.uid) &&
      typeof scope === 'string' &&
      (scope === a.path || (!c.noRecursive && !c.isExact && (!scope || a.path.startsWith(scope + '/'))))
    )
  })
  if (!grant) throw new Error(accessError)
  const {blob} = await verifiedObject(t.server, grant.id)
  const cap = decode<Record<string, unknown>>(blob.data)
  if (
    cap.type !== 'Capability' ||
    cap.role !== grant.role ||
    (cap.path ?? '') !== (grant.path ?? '') ||
    cap.audience ||
    !(cap.delegate instanceof Uint8Array) ||
    base58btc.encode(cap.delegate) !== t.account ||
    !(cap.signer instanceof Uint8Array) ||
    base58btc.encode(cap.signer) !== a.uid ||
    !verifyBlob(blob.data)
  )
    throw new Error(accessError)
  return blob
}
function displayText(meta: Record<string, unknown>, key: string) {
  if (meta[key] == null) return ''
  if (typeof meta[key] !== 'string') throw new Error('Invalid app name or description.')
  return meta[key]
}

export async function loadAppSettings(
  store: SecretStore,
  target: AppSettingsTarget,
  nowMs: number,
): Promise<AppSettingsPage> {
  const a = targetAddress(target)
  const doc = await readApp(target, a)
  const own = await declarations(target.server, doc)
  const rows = configRows(own.schemas)
  async function readAccess() {
    if (target.pinned) return 'Historical versions are read-only.'
    if (!writableDoc(doc)) return 'This app generation or visibility cannot be edited here.'
    try {
      if (!target.account || !signerFor(store, target.account)) return 'Choose a local signing identity.'
      await writeAccess(target, a)
      return ''
    } catch {
      return 'Write access could not be verified for this identity.'
    }
  }
  const [accessReason, linked, status] = await Promise.all([
    readAccess(),
    toolRequirements(target, a, doc),
    hostStatus(store, target, a, doc, nowMs),
  ])
  const effective = effectiveConfigRows(rows, linked.tools)
  const values = doc.metadata.publicConfig ?? {}
  if (!map(values)) throw new Error('Invalid published public configuration.')
  return {
    base: {
      ...target,
      publicSchemaId: own.publicSchemaId,
      privateSchemaId: own.privateSchemaId,
      genesis: doc.genesis,
      generation: String(doc.generationInfo?.generation ?? ''),
    },
    name: displayText(doc.metadata, 'name'),
    summary: displayText(doc.metadata, 'summary'),
    rows,
    canEdit: !accessReason,
    accessReason,
    requirements: {
      rows: effective,
      complete: linked.complete,
      host: status.host,
      missing: missingConfig(effective, values, status.keys),
    },
  }
}

function sameScope(t: AppSettingsTarget, b: AppSettingsBase) {
  if (
    t.pinned !== false ||
    b.pinned !== false ||
    !t.account ||
    t.account !== b.account ||
    t.appId !== b.appId ||
    t.server !== b.server ||
    t.version !== b.version
  )
    throw new Error(scopeError)
}

const inFlight = new Set<string>()
/** One explicit Save, not an autosave. No tool/host write, implicit create, move or redirect-following.
 * PublishBlobs has no compare-and-swap: a concurrent write after the last read can create another
 * head. Never rebase here; a missing exact readback must not replace published UI with draft state.
 */
export async function saveAppSettings(
  store: SecretStore,
  currentTarget: AppSettingsTarget,
  base: AppSettingsBase,
  draft: AppSettingsDraft,
  nowMs: number,
): Promise<AppSettingsReceipt> {
  sameScope(currentTarget, base)
  const a = targetAddress(currentTarget)
  const key = JSON.stringify([currentTarget.server, a.id])
  if (inFlight.has(key)) throw new Error('This app is already saving.')
  inFlight.add(key)
  try {
    return await publish(store, currentTarget, a, base, draft, nowMs)
  } finally {
    inFlight.delete(key)
  }
}
async function publish(
  store: SecretStore,
  t: AppSettingsTarget,
  a: Address,
  base: AppSettingsBase,
  draft: AppSettingsDraft,
  nowMs: number,
): Promise<AppSettingsReceipt> {
  const server = secureBase(t.server)
  const doc = await readApp(t, a)
  if (!writableDoc(doc) || doc.genesis !== base.genesis || String(doc.generationInfo!.generation) !== base.generation)
    throw new Error(scopeError)
  const own = await declarations(server, doc)
  if (base.publicSchemaId !== own.publicSchemaId || base.privateSchemaId !== own.privateSchemaId)
    throw new Error('A referenced schema changed. Reload Settings.')
  if (typeof draft.name !== 'string' || typeof draft.summary !== 'string')
    throw new Error('Invalid app name or description.')
  const blobs = new Map<string, BlobData>()
  const attrs: {key: string[]; value: string | null}[] = []
  for (const k of ['name', 'summary'] as const)
    if (draft[k] !== displayText(doc.metadata, k)) attrs.push({key: [k], value: draft[k]})
  const changes: Partial<ConfigSchemas> = configSchemaChanges(own.schemas, draft.rows)
  const original = configRows(own.schemas)
  for (const group of groups) {
    // Old private schemas may declare defaults; don't republish that binding on a name-only Save.
    const oldById = new Map(original[group].map((row) => [row.id, row]))
    const unchanged =
      draft.rows[group].length === oldById.size &&
      draft.rows[group].every((row) => {
        const old = oldById.get(row.id)
        return (
          old &&
          old.name === row.name &&
          old.description === row.description &&
          old.kind === row.kind &&
          old.required === row.required
        )
      })
    if (unchanged) continue
    const schema = changes[group]
    if (schema === undefined) continue
    const blob = schema && freeze(schema)
    if (blob) blobs.set(blob.cid, blob)
    attrs.push({key: [group + 'ConfigSchema'], value: blob ? `ipfs://${blob.cid}` : null})
  }
  if (!attrs.length) throw new Error('No settings have changed.')

  const history = await api(server, 'ListChanges', {targetId: a.id})
  if (history?.latestVersion !== t.version) throw new Error(scopeError)
  let previous: ReturnType<typeof previousProfile>
  try {
    previous = previousProfile(doc, history)
  } catch {
    throw new Error('Incomplete app history. Reload Settings before saving.')
  }
  const heads = t.version.split('.')
  const timestampMs = history.changes.reduce((time: number, c: {id: string; createTime?: string}) => {
    const ts = c.createTime && heads.includes(c.id) ? Date.parse(c.createTime) : NaN
    return Number.isFinite(ts) ? Math.max(time, ts + 1) : time
  }, Math.floor(nowMs))
  const grant = await writeAccess(t, a)
  if (grant) blobs.set(grant.cid, grant)
  // Resource and ListChanges can come from different moments. Check the address/heads AND
  // generation once more after the asynchronous schema, capability and DAG reads; never sign on a new base.
  const latest = await readApp(t, a)
  if (
    !writableDoc(latest) ||
    latest.genesis !== base.genesis ||
    String(latest.generationInfo!.generation) !== base.generation
  )
    throw new Error(scopeError)
  await yieldCryptoTurn()
  sameScope(t, base)
  const key = signerFor(store, t.account)
  if (!key || key.accountId !== base.account)
    throw new Error('The selected signing identity is no longer on this device.')
  const signer = {principal: principalFromEd25519(key.publicKey), sign: async (bytes: Uint8Array) => key.sign(bytes)}
  const {unsignedBytes} = createChangeOps({
    ops: attrs.map((attr) => ({type: 'SetAttributes', attrs: [attr]})),
    genesisCid: CID.parse(previous.genesis),
    deps: heads.map((h) => CID.parse(h)),
    depth: previous.depth + 1,
    timestampMs,
  })
  const change = await createChange(unsignedBytes, signer)
  const version = change.cid.toString()
  const ref = await createVersionRef(
    {
      space: a.uid,
      path: a.path,
      genesis: previous.genesis,
      version,
      generation: previous.generation,
      capability: grant?.cid,
      timestampMs,
    },
    signer,
  )
  blobs.set(version, {cid: version, data: change.bytes})
  for (const {data} of ref.blobs) {
    const cid = cidFromBytes(data).toString()
    blobs.set(cid, {cid, data})
  }
  let response: Response
  try {
    response = await fetch(server + '/api/PublishBlobs', {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      exactTimeout: 15000,
      headers: {'Content-Type': 'application/cbor', Accept: 'application/json'},
      body: encode({blobs: [...blobs.values()]}),
    } as unknown as RequestInit)
  } catch {
    throw new Error('Publication not confirmed. Reload the app before retrying.')
  }
  if (!response.ok) throw new Error(`The server refused the publication (${response.status}).`)
  try {
    const ack = decodeEnvelope(await response.json())
    if (!Array.isArray(ack?.cids) || [...blobs.keys()].some((cid) => !ack.cids.includes(cid))) throw new Error()
  } catch {
    throw new Error('Publication not confirmed. Reload the app before retrying.')
  }
  let page: AppSettingsPage | null = null
  try {
    page = await loadAppSettings(store, {...t, version}, nowMs)
  } catch {
    /* The node may not have indexed the Ref yet. */
  }
  return {ok: true, version, page}
}
