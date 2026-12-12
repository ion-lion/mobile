// Disposable single-head, owner-only app. No private key or live Seed service in this fixture.
import {CID} from 'multiformats/cid'
import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes, verifyBlob} from '../../src/crypto/blob'
import {decode, encode} from '../../src/crypto/cbor'

// Dedicated public test identity: do not shadow the shared Me fixture in /api/Account.
const owner = 'z6MkuAE3yZYpN1dg2rYdPQq4DLPiZowqcSVGwYGh3mHExUoM'
const path = '/settings-app'
const appId = `hm://${owner}${path}`
const type = (name: string) => `hm://hyper.media/${name}`
const api = (json: unknown) => Response.json({json})
const unavailable = () => new Response(null, {status: 503})
const cidOf = (value: unknown) => cidFromBytes(encode(value)).toString()
const genesis = cidOf({fixture: appId})
const created = '2025-01-01T00:00:00.000Z'
const generation = 1
const schema = (key: string) => ({
  type: type('struct'),
  properties: {[key]: {value: {type: type('string')}, required: true}},
})
function initial() {
  const pub = schema('city'),
    priv = schema('token')
  return {
    metadata: {
      type: type('app'),
      name: 'Weather app',
      summary: 'Forecasts',
      publicConfigSchema: `ipfs://${cidOf(pub)}`,
      privateConfigSchema: `ipfs://${cidOf(priv)}`,
      publicConfig: {units: 'metric'},
    } as Record<string, unknown>,
    schemas: new Map<string, unknown>([
      [cidOf(pub), pub],
      [cidOf(priv), priv],
    ]),
    changes: [{id: genesis, deps: [] as string[], createTime: created}],
    faults: {schema: false, publish: false, afterPublishRead: false},
  }
}
let state = initial()
const head = () => state.changes[state.changes.length - 1]!
const publishes = () => state.changes.length - 1

export async function settingsControl(req: Request, url: URL) {
  if (req.method !== 'POST') return new Response(null, {status: 405})
  const input = await req.json().catch(() => null)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return new Response(null, {status: 400})
  switch (url.pathname) {
    case '/app-settings-fixture/reset':
      state = initial()
      return Response.json({ok: true})
    case '/app-settings-fixture/assert':
      return Response.json({publishes: publishes()}, {status: input.publishes === publishes() ? 200 : 409})
    case '/app-settings-fixture/fault': {
      const keys = Object.keys(input)
      const k = keys[0] as keyof typeof state.faults
      if (keys.length !== 1 || !Object.hasOwn(state.faults, k) || typeof input[k] !== 'boolean') break
      state.faults[k] = input[k]
      return Response.json({ok: true})
    }
  }
  return new Response(null, {status: 400})
}

export function readSettingsFixture(url: URL): Response | null {
  const id = url.searchParams.get('id')
  switch (url.pathname) {
    case '/api/Account':
      if (id === owner) return api({type: 'account', metadata: {name: 'Fixture owner'}})
      break
    case '/api/DocumentInfo':
    case '/api/Resource': {
      if (id !== appId && id !== `${appId}?v=${head().id}`) break
      if (publishes() && state.faults.afterPublishRead) return unavailable()
      const info = {
        id: {uid: owner, path: [path.slice(1)]},
        version: head().id,
        authors: [owner],
        metadata: {...state.metadata, appEnvironmentUrl: url.origin},
        updateTime: head().createTime,
      }
      return api(
        url.pathname === '/api/DocumentInfo'
          ? {type: 'document', ...info}
          : {
              type: 'document',
              document: {
                ...info,
                account: owner,
                path,
                genesis,
                visibility: 'PUBLIC',
                generationInfo: {generation: String(generation), genesis},
                content: [],
                createTime: created,
              },
            },
      )
    }
    case '/api/Query': {
      const [q] = JSON.parse(url.searchParams.get('includes') ?? '[]')
      if (q?.space === owner && q.path === path && q.mode === 'Children') return api({results: []})
      break
    }
    case '/api/ListChanges':
      if (url.searchParams.get('targetId') === appId) return api({latestVersion: head().id, changes: state.changes})
      break
    case '/api/ListCapabilities':
      if (url.searchParams.get('targetId') === appId) return api({capabilities: []})
      break
    case '/api/GetCID': {
      const cid = url.searchParams.get('cid') ?? ''
      if (state.schemas.has(cid)) return state.faults.schema ? unavailable() : api({value: state.schemas.get(cid)})
    }
  }
  return null
}

function requireValid(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
// Reject unmodelled operation/Ref fields instead of acknowledging and silently ignoring them.
function onlyFields(value: object, fields: string[]) {
  return Object.keys(value).every((k) => fields.includes(k))
}
const isOwner = (p: unknown) => p instanceof Uint8Array && base58btc.encode(p) === owner
const link = (v: unknown) => CID.asCID(v)?.toString()
const oneLink = (v: unknown, cid: string) => Array.isArray(v) && v.length === 1 && link(v[0]) === cid

// Status is a signed, read-only GetAppRun; never acknowledge run/config actions.
export async function settingsHost(req: Request) {
  try {
    const data = new Uint8Array(await req.arrayBuffer())
    const msg = decode<any>(data)
    requireValid(
      msg.type === 'AgentsAction' &&
        msg.protocol === 3 &&
        isOwner(msg.account) &&
        isOwner(msg.signer) &&
        verifyBlob(data) &&
        msg.action?._ === 'GetAppRun' &&
        msg.action.appId === appId,
      'Invalid status request',
    )
    return new Response(encode({_: 'AppRunResponse', run: null}), {headers: {'Content-Type': 'application/cbor'}})
  } catch {
    return new Response(null, {status: 400})
  }
}

type InputBlob = {cid?: string; data: Uint8Array}
export function publishSettingsFixture(input: InputBlob[]): Response {
  if (state.faults.publish) return unavailable()
  requireValid(input.length >= 2 && input.length <= 4, 'Expected a Change, Ref and at most two schemas')
  const blobs = input.map(({cid, data}) => {
    requireValid(data instanceof Uint8Array && cidFromBytes(data).toString() === cid, 'Blob CID mismatch')
    return {cid, data, value: decode<any>(data)}
  })
  const cids = blobs.map((b) => b.cid)
  requireValid(new Set(cids).size === cids.length, 'Duplicate blob')
  const signed = (type: string) => {
    const matches = blobs.filter((b) => b.value?.type === type)
    const blob = matches[0]
    requireValid(
      matches.length === 1 && blob && isOwner(blob.value.signer) && verifyBlob(blob.data),
      `Invalid signed ${type}`,
    )
    return blob
  }
  const {value: change, cid: version} = signed('Change')
  const {value: ref} = signed('Ref')
  requireValid(
    onlyFields(ref, ['type', 'ts', 'sig', 'signer', 'path', 'heads', 'genesisBlob', 'generation']) &&
      ref.path === path &&
      link(ref.genesisBlob) === genesis &&
      ref.generation === generation &&
      oneLink(ref.heads, version),
    'Wrong Ref target',
  )
  const prev = head()
  requireValid(
    onlyFields(change, ['type', 'ts', 'sig', 'signer', 'body', 'genesis', 'depth', 'deps']) &&
      link(change.genesis) === genesis &&
      oneLink(change.deps, prev.id) &&
      change.depth === state.changes.length &&
      Number.isSafeInteger(change.ts) &&
      change.ts > Date.parse(prev.createTime) &&
      change.ts === ref.ts,
    'Wrong Change base/time',
  )
  const createTime = new Date(change.ts).toISOString()
  const ops = change.body?.ops
  requireValid(
    Array.isArray(ops) &&
      ops.length &&
      onlyFields(change.body, ['ops', 'opCount']) &&
      change.body.opCount === ops.length,
    'Invalid Change body',
  )
  const metadata = {...state.metadata},
    schemas = new Map(state.schemas),
    used = new Set<string>(),
    keys = new Set<string>()
  for (const op of ops) {
    requireValid(
      op.type === 'SetAttributes' && onlyFields(op, ['type', 'attrs']) && Array.isArray(op.attrs) && op.attrs.length,
      'Expected metadata ops only',
    )
    for (const attr of op.attrs) {
      const {key, value} = attr
      requireValid(
        onlyFields(attr, ['key', 'value']) && Array.isArray(key) && key.length === 1 && !keys.has(key[0]),
        'Invalid attribute path',
      )
      const [k] = key
      keys.add(k)
      if (k === 'name' || k === 'summary') requireValid(typeof value === 'string', 'Expected text')
      else {
        requireValid(k === 'publicConfigSchema' || k === 'privateConfigSchema', 'Unexpected attribute')
        if (value === null) {
          delete metadata[k]
          continue
        }
        const blob = blobs.find((b) => `ipfs://${b.cid}` === value)
        requireValid(
          blob &&
            blob.value.type === type('struct') &&
            blob.value.properties &&
            typeof blob.value.properties === 'object' &&
            !Array.isArray(blob.value.properties),
          'Expected referenced schema',
        )
        schemas.set(blob.cid, blob.value)
        used.add(blob.cid)
      }
      metadata[k] = value
    }
  }
  requireValid(used.size + 2 === blobs.length, 'Unexpected extra blob')
  // No fixture mutations before the complete, linked bundle passes validation.
  state.metadata = metadata
  state.schemas = schemas
  state.changes.push({id: version, deps: [prev.id], createTime})
  return api({cids})
}
