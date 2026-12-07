// Read-only model of published host settings. No call to a runtime or a private-config API.
import {blake2b} from '@noble/hashes/blake2.js'
import {sha256} from '@noble/hashes/sha2.js'
import {CID} from 'multiformats/cid'
import {decode, strictEncode} from '../crypto/vendor/codecs.js'
import {parseSeedAddress} from '../read/address'
import {apiUrl} from '../read/client'
import {decodeEnvelope} from '../read/superjson'

const HM = 'hm://hyper.media/'
const MAX_TOOLS = 32
const MAX_FIELDS = 128
const HOST_ERROR = 'Could not verify the published settings host.'
const LOAD_ERROR = 'Could not verify all declarations.'
const UNSUPPORTED = 'These declarations cannot be edited on this device.'
const own = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key)
const map = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error(LOAD_ERROR)
}
class Unsupported extends Error {}
function supported(ok: unknown): asserts ok {
  if (!ok) throw new Unsupported(UNSUPPORTED)
}

export type ConfigField = {
  name: string
  description: string
  provenance: string
  required: boolean
  type: 'string' | 'integer' | 'float' | 'boolean'
  format?: string
}
export type ConfigScalar = string | number | boolean | null

// Built-in text refinements the desktop schema editor emits. Never execute a published regex.
const textFormats = ['hm-url', 'ipfs-url', 'url', 'date', 'date-time', 'hm-profile']
function validText(field: ConfigField, text: string) {
  if (field.format === 'date') return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(text)
  if (field.format === 'date-time')
    return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.test(
      text,
    )
  if (field.format === 'hm-profile') return /^hm:\/\/z[1-9A-HJ-NP-Za-km-z]{40,}$/.test(text)
  // The library's url, hm-url and ipfs-url are format hints on an otherwise plain string.
  return true
}

/** Blank removes a public attribute. Callers must omit blank secret entries, not submit null. */
export function parseConfigValue(field: ConfigField, text: string): ConfigScalar {
  if (text === '') return null
  if (field.type === 'string' && validText(field, text)) return text
  if (field.type === 'boolean') {
    if (text === 'true') return true
    if (text === 'false') return false
  }
  if (
    (field.type === 'integer' || field.type === 'float') &&
    /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)
  ) {
    const value = Number(text)
    if (field.type === 'integer' ? /^-?\d+$/.test(text) && Number.isSafeInteger(value) : Number.isFinite(value))
      return value
  }
  throw new Error('Enter a value matching the declared type.')
}

/** Schema property defaults initialize new structs, not existing host config. apps/src/app-running.ts
 * supplies the host's publicConfig itself (not the referenced tool's metadata or schema defaults). */
export function isMissingPublic(field: ConfigField, publicConfig: Record<string, unknown> | null | undefined): boolean {
  if (!field.required) return false
  const value = publicConfig && own(publicConfig, field.name) ? publicConfig[field.name] : null
  return value == null || value === ''
}

type Target = {base: string; uid: string; path: string[]; version: string | null}
function target(link: string): Target {
  check(typeof link === 'string' && link.length <= 4096)
  const a = parseSeedAddress(link)
  check(a.kind === 'seed' && (a.source.kind === 'account' || a.source.kind === 'gateway') && !a.fragment)
  check(
    (a.target.kind === 'publication' || a.target.kind === 'resource') &&
      a.query.every((f) => f.key === 'v' || f.key === 'l'),
  )
  const {uid} = a.source
  const {path, version} = a.target
  const base = 'hm://' + [uid, ...path.map(encodeURIComponent)].join('/')
  return {base, uid, path, version: version.kind === 'pinned' ? version.value : null}
}
const requestId = (t: Target) => t.base + (t.version ? '?v=' + t.version : '')
function heads(version: unknown): string {
  check(typeof version === 'string' && version.length > 0 && version.length <= 4096)
  const all = version.split('.').map((head) => {
    const cid = CID.parse(head)
    check(cid.code === 0x71)
    return cid.toString()
  })
  check(new Set(all).size === all.length)
  return all.sort().join('.')
}
function verifiedDocument(resource: any, t: Target) {
  const d = resource?.document
  check(resource?.type === 'document' && map(d) && map(d.metadata))
  check(d.account === t.uid && d.path === (t.path.length ? '/' + t.path.join('/') : ''))
  const version = heads(d.version)
  if (t.version) check(version === heads(t.version))
  // Resource.id is the request echo, not a substitute for the returned body's identity.
  if (resource.id !== undefined) {
    const id = resource.id
    check(map(id) && id.uid === t.uid && id.id === t.base)
    check(JSON.stringify(id.path ?? []) === JSON.stringify(t.path) && !id.blockRef && !id.blockRange)
    check(!id.pageParams || Object.keys(id.pageParams).length === 0)
    check(t.version ? id.latest !== true && heads(id.version) === version : id.version == null)
  }
  return d
}

/** Same order as appEmbeddedChildren followed by hostToolReferences: only top-level blocks,
 * direct children always latest, outside cards pinned unless the citation also has `&l`. */
function toolTargets(host: Target, content: unknown): Target[] {
  check(Array.isArray(content) && content.length <= 1024)
  const children: Target[] = [],
    references: Target[] = []
  const seen = new Set<string>()
  for (const node of content) {
    const block = node?.block
    check(map(block) && typeof block.type === 'string')
    if (block.type !== 'Embed') continue
    check(typeof block.link === 'string' && block.id)
    // A child embed lists its whole document, even if it displays an excerpt. Outside excerpts
    // are content, not tool references. Never adopt the server from a gateway link.
    if (!block.link.startsWith('hm://') && !/^https?:\/\/[^/]+\/hm\//.test(block.link)) continue
    const fragment = block.link.indexOf('#')
    const t = target(fragment < 0 ? block.link : block.link.slice(0, fragment))
    const child =
      t.uid === host.uid && t.path.length === host.path.length + 1 && host.path.every((p, i) => t.path[i] === p)
    if (!child && (fragment >= 0 || block.attributes?.view !== 'Card' || !t.path.length || t.base === host.base))
      continue
    if (seen.has(t.base)) continue
    seen.add(t.base)
    check(seen.size <= MAX_TOOLS)
    if (child) children.push({...t, version: null})
    else references.push(t)
  }
  return [...children, ...references]
}

function schemaCID(ref: unknown) {
  check(typeof ref === 'string' && ref.length <= 256)
  const cid = CID.parse(ref.replace(/^ipfs:\/\//, ''))
  check(cid.code === 0x71 && cid.version === 1)
  return cid
}
function verifyBlob(cid: CID, bytes: Uint8Array) {
  const hash = cid.multihash
  supported(hash.code === 0x12 || hash.code === 0xb220)
  const digest = hash.code === 0x12 ? sha256(bytes) : blake2b(bytes, {dkLen: 32})
  check(hash.size === digest.length && digest.every((n, i) => n === hash.digest[i]))
}

/** GetCID wraps DAG-JSON in {value}; reconstitute its CID links before checking the canonical bytes. */
function fromDagJson(value: any, depth = 0, budget = {nodes: 0}): any {
  check(depth <= 24 && ++budget.nodes <= 8192)
  if (Array.isArray(value)) return value.map((v) => fromDagJson(v, depth + 1, budget))
  if (!map(value)) return value
  if (own(value, '/')) {
    supported(Object.keys(value).length === 1 && typeof value['/'] === 'string')
    return CID.parse(value['/'])
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fromDagJson(v, depth + 1, budget)]))
}

// A per-load cache: one read per distinct document revision and schema, no stale cross-host data.
function reader(server: string) {
  const base = server.replace(/\/+$/, '')
  let remaining = 6 * 1024 * 1024,
    requests = 0
  const docs = new Map<string, Promise<Record<string, any>>>()
  const blobs = new Map<string, Promise<any>>()
  async function get(url: string, limit: number, accept: string) {
    limit = Math.min(remaining, limit)
    check(limit > 0 && ++requests <= 100)
    const response = await fetch(url, {
      headers: {Accept: accept},
      redirect: 'error',
      exactTimeout: 10_000,
      exactIndependentHttp: {maxResponseBytes: limit},
    } as RequestInit)
    if (!response.ok) return {status: response.status, bytes: new Uint8Array(0)}
    check(Number(response.headers.get('content-length') || 0) <= limit)
    const bytes = new Uint8Array(await response.arrayBuffer())
    check(bytes.length <= limit)
    remaining -= bytes.length
    return {status: 200, bytes}
  }
  const json = (bytes: Uint8Array) => decodeEnvelope(JSON.parse(new TextDecoder().decode(bytes)))
  function document(t: Target) {
    const id = requestId(t)
    if (!docs.has(id))
      docs.set(
        id,
        get(apiUrl(base, 'Resource', {id}), 512 * 1024, 'application/json').then((r) => {
          check(r.status === 200)
          return verifiedDocument(json(r.bytes), t)
        }),
      )
    return docs.get(id)!
  }
  async function loadBlob(cid: CID) {
    const key = cid.toString(),
      limit = 96 * 1024
    const r = await get(apiUrl(base, 'GetCID', {cid: key}), limit, 'application/json')
    if (r.status === 404 || r.status === 405 || r.status === 501) {
      const raw = await get(`${base}/ipfs/${key}`, limit, 'application/vnd.ipld.dag-cbor')
      check(raw.status === 200)
      verifyBlob(cid, raw.bytes)
      return decode(raw.bytes)
    }
    check(r.status === 200)
    const value = fromDagJson(json(r.bytes)?.value)
    check(map(value))
    verifyBlob(cid, strictEncode(value))
    return value
  }
  async function schema(ref: unknown) {
    supported(typeof ref === 'string' && ref.length > 0)
    if (/^(?:hm|https?):\/\//.test(ref)) ref = (await document(target(ref))).metadata.schemaDefinition
    const cid = schemaCID(ref),
      key = cid.toString()
    if (!blobs.has(key)) blobs.set(key, loadBlob(cid))
    return blobs.get(key)!
  }
  return {document, schema}
}

function onlyKeys(obj: Record<string, any>, allowed: string[]) {
  return Object.keys(obj).every((key) => allowed.includes(key))
}
function struct(schema: any, provenance: string): ConfigField[] {
  supported(
    map(schema) &&
      schema.type === HM + 'struct' &&
      onlyKeys(schema, ['type', 'properties', 'description', 'schema', 'values']),
  )
  supported(schema.schema === undefined || CID.asCID(schema.schema) || typeof schema.schema === 'string')
  supported(schema.values === undefined || (map(schema.values) && !Object.keys(schema.values).length))
  const properties = schema.properties === undefined ? {} : schema.properties
  supported(map(properties) && Object.keys(properties).length <= MAX_FIELDS)
  return Object.entries(properties).map(([name, entry]) => {
    supported(
      name.length > 0 &&
        name.length <= 128 &&
        !/[\x00-\x1f\x7f]/.test(name) &&
        !(name in Object.prototype) &&
        name !== 'prototype',
    )
    supported(map(entry) && onlyKeys(entry, ['value', 'required', 'description', 'default']))
    supported(entry.required === undefined || typeof entry.required === 'boolean')
    supported(
      entry.description === undefined || (typeof entry.description === 'string' && entry.description.length <= 2048),
    )
    const value = entry.value
    supported(map(value) && onlyKeys(value, ['type', 'format', 'description']) && typeof value.type === 'string')
    supported(value.type.startsWith(HM))
    const kind = value.type.slice(HM.length)
    const namedFormat =
      kind === 'account' ? 'hm-profile' : textFormats.includes(kind) && kind !== 'hm-profile' ? kind : undefined
    const format = namedFormat || value.format
    const type = namedFormat ? 'string' : kind
    supported(value.format === undefined || (type === 'string' && !namedFormat && textFormats.includes(value.format)))
    supported(type === 'string' || type === 'boolean' || type === 'integer' || type === 'float')
    return {
      name,
      description: entry.description ?? '',
      provenance,
      type,
      ...(format ? {format} : {}),
      required: entry.required === true,
    }
  })
}

type DeclSource = {metadata: Record<string, any>; provenance: string; host: boolean}
type Section = 'public' | 'private'
async function fieldsFor(section: Section, sources: DeclSource[], read: ReturnType<typeof reader>) {
  const fields = new Map<string, ConfigField>(),
    hostNames = new Set<string>()
  try {
    for (const source of sources) {
      const key = section + 'ConfigSchema'
      if (!own(source.metadata, key)) continue
      const schema = await read.schema(source.metadata[key])
      for (const field of struct(schema, source.provenance)) {
        if (source.host) hostNames.add(field.name)
        const previous = fields.get(field.name)
        if (!previous) fields.set(field.name, field)
        else if (!hostNames.has(field.name)) {
          supported(previous.type === field.type && previous.format === field.format)
          // Both tools receive this value by name. It is needed if either tool requires it.
          previous.required ||= field.required
          if (field.provenance !== previous.provenance) previous.provenance += '; ' + field.provenance
        }
      }
      supported(fields.size <= MAX_FIELDS)
    }
    return {fields: [...fields.values()], error: ''}
  } catch (e) {
    return {fields: [], error: e instanceof Unsupported ? UNSUPPORTED : LOAD_ERROR}
  }
}

export type Declarations = {
  kind: 'app' | 'agent' | 'tool'
  document: any
  publicFields: ConfigField[]
  privateFields: ConfigField[]
  publicError: string
  privateError: string
}

/** Only latest, canonical app/agent hosts. Standalone tool settings require a verified editor/run
 * context; the type of a tool document alone does not establish that it stands on its own. */
export async function loadDeclarations(server: string, hostId: string): Promise<Declarations> {
  try {
    const host = target(hostId)
    check(host.base === hostId)
    const read = reader(server),
      doc = await read.document(host)
    const kind = doc.metadata.type === HM + 'app' ? 'app' : doc.metadata.type === HM + 'agent' ? 'agent' : null
    check(kind)
    // Return the published state needed for address, authority, and change construction; not an
    // arbitrary server payload. No private config value (including an erroneous metadata key).
    const {account, path, version, genesis, generationInfo, visibility, authors} = doc
    const metadata = Object.fromEntries(
      ['type', 'name', 'publicConfig', 'appEnvironmentUrl', 'agentServerUrl']
        .filter((k) => own(doc.metadata, k))
        .map((k) => [k, doc.metadata[k]]),
    )
    const document = {account, path, version, genesis, generationInfo, visibility, authors, metadata}
    const sources: DeclSource[] =
      kind === 'app' ? [{metadata: doc.metadata, host: true, provenance: 'For this app'}] : []
    try {
      for (const t of toolTargets(host, doc.content)) {
        const d = await read.document(t)
        if (d.metadata.type !== HM + 'tool') continue
        const name = d.metadata.name || t.path[t.path.length - 1]
        check(typeof name === 'string' && name.length <= 256)
        sources.push({metadata: d.metadata, provenance: 'For ' + name, host: false})
      }
    } catch {
      return {kind, document, publicFields: [], privateFields: [], publicError: LOAD_ERROR, privateError: LOAD_ERROR}
    }
    const pub = await fieldsFor('public', sources, read)
    const priv = await fieldsFor('private', sources, read)
    // Don't let a typed form coerce an incompatible already-published config value to text.
    if (own(metadata, 'publicConfig')) {
      const cfg = metadata.publicConfig
      if (
        !map(cfg) ||
        pub.fields.some((f) => {
          if (!own(cfg, f.name) || cfg[f.name] == null || cfg[f.name] === '') return false
          const v = cfg[f.name]
          return f.type === 'integer'
            ? !Number.isSafeInteger(v)
            : f.type === 'float'
              ? !Number.isFinite(v)
              : typeof v !== f.type || (f.type === 'string' && !validText(f, v))
        })
      ) {
        pub.fields = []
        pub.error = UNSUPPORTED
      }
    }
    return {
      kind,
      document,
      publicFields: pub.fields,
      privateFields: priv.fields,
      publicError: pub.error,
      privateError: priv.error,
    }
  } catch {
    throw new Error(HOST_ERROR)
  }
}
