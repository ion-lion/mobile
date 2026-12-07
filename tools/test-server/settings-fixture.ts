import {
  cidFromBytes,
  createChange,
  createChangeOps,
  createVersionRef,
  keyPairFromMnemonic,
  principalToString,
  signerFromKeyPair,
  verifyBlob,
  type DocumentOperation,
} from '../../src/crypto/index'
import {decode, strictEncode} from '../../src/crypto/vendor/codecs.js'

// Public BIP39 vector (zero entropy); matches the regular /me/import flow in the contract.
export const settingsMnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const pair = keyPairFromMnemonic(settingsMnemonic)
export const settingsOwner = pair.accountId
const signer = signerFromKeyPair(pair)
const root = `hm://${settingsOwner}`
const HM = 'hm://hyper.media/'
export const settingsOrigin = 'http://localhost:4790'
const runtimeBase = '/settings-fixture/hm/api/'
const initialTime = Date.parse('2025-01-01T00:00:00Z')
const generation = 1
const schemas = new Map<string, unknown>()
function schema(name: string, description: string) {
  const value = {type: HM + 'struct', properties: {[name]: {required: true, description, value: {type: HM + 'string'}}}}
  return fixtureSchema(value)
}
export function fixtureSchema(value: unknown) {
  const cid = cidFromBytes(strictEncode(value)).toString()
  schemas.set(cid, value)
  return `ipfs://${cid}`
}
const declarations = {
  publicConfigSchema: schema('region', 'Forecast region'),
  privateConfigSchema: schema('apiKey', 'Forecast provider key'),
}
const baseConfig = {untouched: 'keep'}
const audit = () => ({publishes: 0, privateAttempts: 0, privateWrites: 0, unexpectedActions: 0})
function runtimePath(kind: 'app' | 'agent') {
  return `${runtimeBase}${kind}s`
}

// Resource responses materialize public document state, backed by real signed Change and Ref blobs.
export async function makeDoc(path: string, meta: Record<string, unknown>, content: {block: Record<string, string>}[] = [], docSigner = signer) {
  const metadata: Record<string, unknown> = {...meta, ...(meta.type === HM + 'tool' ? {} : {publicConfig: {...baseConfig}})}
  const ops: DocumentOperation[] = Object.entries(metadata).map<DocumentOperation>(([name, value]) =>
    name === 'publicConfig'
      ? {type: 'SetAttributes', attrs: [{key: ['publicConfig', 'untouched'], value: baseConfig.untouched}]}
      : {type: 'SetAttributes', attrs: [{key: [name], value: String(value)}]},
  )
  for (const {block} of content) {
    ops.push({type: 'MoveBlocks', blocks: [block.id!], parent: ''}, {type: 'ReplaceBlock', block})
  }
  const change = await createChange(createChangeOps({timestampMs: initialTime, ops}).unsignedBytes, docSigner)
  const genesis = change.cid.toString()
  const ref = await createVersionRef({space: settingsOwner, path, genesis, version: genesis, generation, timestampMs: initialTime}, docSigner)
  const blobs = new Map([[genesis, change.bytes], ...ref.blobs.map(({data}) => [cidFromBytes(data).toString(), data] as const)])
  return {
    genesis, initialBlobs: blobs, blobs: new Map(blobs), path, content, metadata, version: genesis, changes: [{id: genesis, deps: [] as string[]}],
    region: undefined as string | undefined, privateSet: false, refusePrivate: false, counts: audit(),
  }
}
const toolPath = '/settings-agent/forecast'
const app = await makeDoc('/settings-app', {
  type: HM + 'app', name: 'Forecast settings app', appEnvironmentUrl: settingsOrigin + runtimePath('app'), ...declarations,
})
const agent = await makeDoc('/settings-agent', {
  type: HM + 'agent', name: 'Forecast settings agent', agentServerUrl: settingsOrigin + runtimePath('agent'),
}, [{block: {id: 'forecast', type: 'Embed', link: root + toolPath}}])
const tool = await makeDoc(toolPath, {type: HM + 'tool', name: 'Forecast tool', ...declarations})
pair.privateKey.fill(0)
const docs = [app, agent, tool]
const hosts = [app, agent]
const api = (json: unknown) => Response.json({json})
const empty = (status: number) => new Response(null, {status})
const keys = (v: unknown, expected: string[]) =>
  !!v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === expected.length && expected.every((k) => Object.hasOwn(v, k))
const millis = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const principal = (v: unknown) => v instanceof Uint8Array ? principalToString(v) : ''
const blobAt = (cid: string) => docs.find((doc) => doc.blobs.has(cid))?.blobs.get(cid)

export function isSettingsFixture(url: URL): boolean {
  // Reserve the entire throwaway fixture account on both loopback names, even for unknown resources/actions.
  return url.pathname.startsWith('/settings-fixture/') || url.pathname.includes(settingsOwner) ||
    [...url.searchParams.values()].some((value) => value.includes(settingsOwner)) ||
    [url.searchParams.get('cid'), url.pathname.split('/').pop()].some((cid) => cid && (schemas.has(cid) || blobAt(cid)))
}

export async function settingsFixture(req: Request, url: URL): Promise<Response> {
  if (url.pathname === '/settings-fixture/control' && req.method === 'POST') {
    const {kind, reset, refusePrivate, expect} = await req.json()
    const doc = kind === 'app' ? app : kind === 'agent' ? agent : null
    if (!doc) return empty(400)
    if (reset === true) {
      doc.version = doc.genesis
      doc.changes.splice(1)
      doc.blobs = new Map(doc.initialBlobs)
      doc.region = undefined
      doc.privateSet = false
      doc.refusePrivate = false
      doc.counts = audit()
    }
    if (refusePrivate === true) doc.refusePrivate = true
    const counts = doc.counts
    return Response.json(counts, {status: expect === undefined ||
      (keys(expect, Object.keys(counts)) && Object.entries(counts).every(([k, n]) => expect[k] === n)) ? 200 : 409})
  }
  if (url.pathname.startsWith(runtimeBase)) return runtime(req, url.pathname)
  return readFixtureDocs(req, url, docs)
}

export type FixtureDoc = Awaited<ReturnType<typeof makeDoc>>
export function readFixtureDocs(req: Request, url: URL, docs: FixtureDoc[]): Response {
  if (req.method !== 'GET') return empty(405)
  const id = url.searchParams.get('id')
  const doc = docs.find((d) => root + d.path === id)
  switch (url.pathname) {
    case '/api/Account':
      if (id === settingsOwner) return api({type: 'account', metadata: {name: 'Settings fixture owner'}})
      break
    case '/api/Resource':
      if (doc) return api({type: 'document', document: {
        account: settingsOwner, path: doc.path, version: doc.version, genesis: doc.genesis,
        generationInfo: {generation, genesis: doc.genesis}, visibility: 'PUBLIC', authors: [settingsOwner],
        updateTime: new Date(initialTime).toISOString(), content: doc.content,
        metadata: doc.region === undefined ? doc.metadata : {...doc.metadata, publicConfig: {...baseConfig, region: doc.region}},
      }})
      return api({type: 'not-found'})
    case '/api/DocumentInfo':
      if (doc) return api({type: 'document', id: {uid: settingsOwner, path: doc.path.slice(1).split('/')}, version: doc.version})
      break
    case '/api/ResourceMetadata':
      if (doc) return api({metadata: doc.metadata})
      break
    case '/api/Query':
      return api({results: []})
    case '/api/ListComments':
      return api({comments: [], authors: {}})
    case '/api/ListChanges': {
      const target = docs.find((d) => root + d.path === url.searchParams.get('targetId'))
      if (target) return api({latestVersion: target.version, changes: target.changes})
      break
    }
    case '/api/GetCID': {
      const cid = url.searchParams.get('cid') ?? ''
      if (schemas.has(cid)) return api({value: schemas.get(cid)})
      break
    }
    default: {
      const bytes = url.pathname.startsWith('/ipfs/') ? docs.find((d) => d.blobs.has(url.pathname.slice(6)))?.blobs.get(url.pathname.slice(6)) : undefined
      if (bytes) return new Response(bytes, {headers: {'Content-Type': 'application/vnd.ipld.dag-cbor'}})
    }
  }
  return empty(404)
}

// The only shared localhost write route. Let the existing read fixture see non-owned replies only.
export async function publishSettingsFixture(req: Request, extra?: {doc: FixtureDoc; destinations: readonly string[]}): Promise<Response | null> {
  const bytes = new Uint8Array(await req.arrayBuffer())
  try {
    if (bytes.length > 64 * 1024) return empty(413)
    const input = decode(bytes) as any
    if (!keys(input, ['blobs']) || !Array.isArray(input.blobs)) return empty(400)
    if (input.blobs.length === 1) {
      const {data} = input.blobs[0]
      const comment = decode(data) as any
      if (comment.type === 'Comment' && comment.space instanceof Uint8Array && principal(comment.space) !== settingsOwner)
        return null
    }
    if (input.blobs.length !== 2) return empty(422)
    for (const [i, blob] of input.blobs.entries()) {
      if (!(i === 1 && keys(blob, ['data'])) && !keys(blob, ['cid', 'data'])) return empty(422)
      if (!(blob.data instanceof Uint8Array) || (blob.cid !== undefined && cidFromBytes(blob.data).toString() !== blob.cid) ||
        !verifyBlob(blob.data)) return empty(422)
    }
    const [change, ref] = input.blobs.map(({data}: {data: Uint8Array}) => decode(data) as any)
    const doc = extra && ref.path === extra.doc.path ? extra.doc : hosts.find((d) => d.path === ref.path)
    if (!doc || principal(change.signer) !== settingsOwner || principal(ref.signer) !== settingsOwner ||
      !keys(change, ['type', 'body', 'signer', 'ts', 'sig', 'genesis', 'deps', 'depth']) ||
      !keys(ref, ['type', 'signer', 'ts', 'sig', 'genesisBlob', 'generation', 'path', 'heads']) ||
      change.type !== 'Change' || ref.type !== 'Ref' || !millis(change.ts) || ref.ts !== change.ts ||
      String(change.genesis) !== doc.genesis || String(ref.genesisBlob) !== doc.genesis || ref.generation !== generation ||
      change.depth !== doc.changes.length || !oneHead(change.deps, doc.version) || !oneHead(ref.heads, input.blobs[0].cid))
      return empty(422)
    const body = change.body
    if (!keys(body, ['ops', 'opCount']) || body.opCount !== 1 || !Array.isArray(body.ops) || body.ops.length !== 1)
      return empty(422)
    const [op] = body.ops
    if (!keys(op, ['type', 'attrs']) || op.type !== 'SetAttributes' || !Array.isArray(op.attrs) || op.attrs.length !== 1)
      return empty(422)
    const [attr] = op.attrs
    if (!keys(attr, ['key', 'value'])) return empty(422)
    const region = JSON.stringify(attr.key) === '["publicConfig","region"]' && attr.value === 'north'
    const destination = extra && doc === extra.doc && JSON.stringify(attr.key) === '["appEnvironmentUrl"]' &&
      extra.destinations.includes(attr.value)
    if (!region && !destination) return empty(422)
    const version = input.blobs[0].cid
    for (const {data} of input.blobs) doc.blobs.set(cidFromBytes(data).toString(), new Uint8Array(data))
    doc.changes.push({id: version, deps: [doc.version]})
    doc.version = version
    if (region) doc.region = 'north'
    else doc.metadata.appEnvironmentUrl = attr.value
    doc.counts.publishes++
    return api({})
  } catch {
    return empty(400)
  } finally {
    bytes.fill(0)
  }
}

const oneHead = (v: unknown, expected: string) => Array.isArray(v) && v.length === 1 && String(v[0]) === expected

async function runtime(req: Request, path: string): Promise<Response> {
  const doc = path === runtimePath('app') + '/message' ? app : path === runtimePath('agent') + '/message' ? agent : null
  if (!doc) return empty(404)
  if (req.method !== 'POST') return empty(405)
  if (req.headers.get('content-type') !== 'application/cbor') return empty(415)
  const bytes = new Uint8Array(await req.arrayBuffer())
  try {
    if (bytes.length > 64 * 1024) return empty(413)
    const {type, protocol, signer, account, action, ...rest} = decode(bytes) as any
    if (type !== 'AgentsAction' || protocol !== 4 || !keys(rest, ['sig']) ||
      principal(signer) !== settingsOwner || principal(account) !== settingsOwner || !verifyBlob(bytes) ||
      action?.appId !== root + doc.path || !millis(action.ts)) return empty(422)
    if (action._ === 'CheckAppRun' && doc === app && keys(action, ['_', 'appId', 'ts'])) {
      return new Response(strictEncode({_: 'AppRunCheckResponse', allowed: true, run: null}), {
        headers: {'Content-Type': 'application/cbor'},
      })
    }
    if (action._ === 'UpdateAppPrivateConfig') {
      // Never retain a body, an action, or a secret (not even a hash). Only track the key's presence.
      if (!keys(action, ['_', 'appId', 'ts', 'privateConfig']) || !keys(action.privateConfig, ['apiKey']) ||
        typeof action.privateConfig.apiKey !== 'string' || !action.privateConfig.apiKey.length) return empty(422)
      doc.counts.privateAttempts++
      if (doc.refusePrivate) {
        doc.refusePrivate = false
        return empty(409)
      }
      doc.privateSet = true
      doc.counts.privateWrites++
    } else if (action._ !== 'GetAppRun' || !keys(action, ['_', 'appId', 'ts'])) {
      doc.counts.unexpectedActions++ // Includes RunApp, which must never be sent.
      return empty(422)
    }
    return new Response(strictEncode({_: 'AppRunResponse', run: {
      appId: root + doc.path, spaceUid: settingsOwner, startedBy: settingsOwner,
      createdAt: initialTime, updatedAt: initialTime + doc.counts.privateWrites,
      privateConfigKeys: doc.privateSet ? ['apiKey'] : [],
    }}), {headers: {'Content-Type': 'application/cbor'}})
  } catch {
    return empty(400)
  } finally {
    bytes.fill(0)
  }
}
