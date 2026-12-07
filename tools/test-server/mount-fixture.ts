import {CID} from 'multiformats/cid'
import {cidFromBytes, verifyBlob} from '../../src/crypto/blob'
import {decode, encode} from '../../src/crypto/cbor'
import {createChange, createChangeOps} from '../../src/crypto/change'
import {keyPairFromPrivateKey, principalFromEd25519, principalToString, sign} from '../../src/crypto/primitives'
import {site as localSite} from './read-fixture'

// Synthetic identity imported by the Exact fixture; never use this key outside tests.
const key = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
const owner = key.accountId // z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z
const root = `hm://${owner}`
const runtime = 'http://127.0.0.1:3068'
const started = Date.UTC(2025, 0, 1)
const accountMetadata = {name: 'Mount fixture owner'}
const metadata = (name: string) => ({name, type: 'hm://hyper.media/agent', agentServerUrl: runtime})
const id = (path: string) => ({id: root + path, uid: owner, path: path ? [path.slice(1)] : []})
const api = (json: unknown) => Response.json({json}, {headers: {'Cache-Control': 'no-store'}})
const error = (message: string, status = 400) => Response.json({error: message}, {status})

type Change = {id: string; deps: string[]}
type Mount = {path: string; title: string; deleted: boolean; writes: number; genesis: string; changes: Change[]; time: number}
const fixtures = [
  ['/mount-dedicated', 'Dedicated fixture'],
  ['/mount-shared', 'Shared fixture'],
] as const
const initial = Promise.all(fixtures.map(async ([path, title]): Promise<Mount> => {
  const {unsignedBytes} = createChangeOps({
    timestampMs: started,
    ops: [{type: 'SetAttributes', attrs: Object.entries(metadata(title)).map(([k, value]) => ({key: [k], value}))}],
  })
  const {cid} = await createChange(unsignedBytes, {
    principal: principalFromEd25519(key.publicKey),
    sign: async (bytes) => sign(key.privateKey, bytes),
  })
  const genesis = cid.toString()
  return {path, title, deleted: false, writes: 0, genesis, changes: [{id: genesis, deps: []}], time: started}
}))
let mounts = initial.then((docs) => structuredClone(docs))
const head = (doc: Mount) => doc.changes.at(-1)!.id
const snapshot = ({path, title, deleted, writes}: Mount) => ({path, title, deleted, writes})

/** Exact request steps use the runner origin (127.0.0.1); document API calls use localhost. */
export async function mountControl(req: Request, url: URL): Promise<Response | null> {
  if (req.method !== 'POST' || !['/mount-fixture/reset', '/mount-fixture/check'].includes(url.pathname)) return null
  const input: unknown = await req.json().catch(() => null)
  if (!record(input)) return error('Expected a JSON object')
  if (url.pathname.endsWith('/reset')) {
    if (Object.keys(input).length) return error('Reset expects {}')
    mounts = initial.then((docs) => structuredClone(docs))
    await mounts
    return Response.json({ok: true})
  }
  const doc = (await mounts).find((d) => d.path === input.path)
  if (!doc) return error('Unknown mount fixture path', 404)
  const actual = snapshot(doc)
  const ok = Object.entries(actual).every(([k, v]) => input[k] === v)
  return Response.json({ok, actual}, {status: ok ? 200 : 409})
}

function record(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype
}
function only(x: Record<string, unknown>, fields: string) {
  const allowed = fields.split(' ')
  return Object.keys(x).every((key) => allowed.includes(key))
}
function linked(x: unknown, cid: string) {
  return CID.asCID(x)?.toString() === cid
}
function pointsTo(x: unknown, cid: string) {
  return Array.isArray(x) && x.length === 1 && linked(x[0], cid)
}
function safeJson(value: string | null): unknown {
  try { return value === null ? null : JSON.parse(value) } catch { return null }
}

export async function readMountFixture(url: URL): Promise<Response | null> {
  const target = url.searchParams.get('id')
  const docs = await mounts
  const doc = docs.find(({path}) => root + path === target)
  switch (url.pathname) {
    case '/api/Resource': {
      // Preserve the existing site's config while letting its two short URLs resolve to the owner.
      const alias = docs.find(({path}) => `hm://${localSite}${path}` === target)
      if (alias) return api({type: 'redirect', redirectTarget: root + alias.path})
      if (doc?.deleted) return api({type: 'tombstone', id: id(doc.path)})
      if (doc) return api({type: 'document', id: id(doc.path), document: {
        account: owner, path: doc.path, genesis: doc.genesis, version: head(doc),
        generationInfo: {genesis: doc.genesis, generation: '0'}, visibility: 'PUBLIC',
        metadata: metadata(doc.title), authors: [owner], content: [], updateTime: new Date(doc.time).toISOString(),
      }})
      if (target === root) return api({type: 'document', id: id(''), document: {
        account: owner, path: '', metadata: accountMetadata, authors: [owner], content: [],
      }})
      break
    }
    case '/api/Account':
      if (target === owner) return api({type: 'account', id: id(''), metadata: accountMetadata})
      break
    case '/api/DocumentInfo':
      if (doc?.deleted) return api({type: 'tombstone', id: id(doc.path)})
      if (doc) return api({type: 'document', id: id(doc.path), version: head(doc), metadata: metadata(doc.title),
        activitySummary: {commentCount: 0, latestChangeTime: {seconds: String(Math.floor(doc.time / 1000)), nanos: (doc.time % 1000) * 1e6}},
      })
      break
    case '/api/ResourceMetadata':
      if (doc?.deleted) return api({type: 'tombstone', id: id(doc.path)})
      if (doc) return api({metadata: metadata(doc.title)})
      if (target === root) return api({metadata: accountMetadata})
      break
    case '/api/ListChanges': {
      const targetId = url.searchParams.get('targetId')
      const history = docs.find(({path}) => root + path === targetId)
      if (history) return history.deleted ? error('Mount is deleted', 404) : api({latestVersion: head(history), changes: history.changes})
      break
    }
    case '/api/Query': {
      const includes = safeJson(url.searchParams.get('includes'))
      if (!Array.isArray(includes) || includes.length !== 1) break
      const [include] = includes
      if (include?.space !== owner || !['Children', 'AllDescendants'].includes(include.mode)) break
      if (include.path === '') return api({results: docs.filter((d) => !d.deleted).map((d) => ({
        id: id(d.path), path: id(d.path).path, type: 'document', visibility: 'PUBLIC', metadata: metadata(d.title),
      }))})
      if (docs.some((d) => d.path === include.path)) return api({results: []})
      break
    }
    case '/api/ListComments': {
      const targetId = url.searchParams.get('targetId')
      const target = safeJson(targetId)
      if ([root, ...docs.map((d) => root + d.path)].includes(record(target) ? String(target.id) : targetId ?? '')) {
        return api({comments: [], authors: {}})
      }
      break
    }
  }
  return null
}

/** Handle only Change/Ref envelopes. The existing local comment writer keeps its own route. */
export async function publishMountFixture(req: Request): Promise<Response | null> {
  let envelope: unknown
  try { envelope = decode(new Uint8Array(await req.clone().arrayBuffer())) } catch { return null }
  if (!record(envelope) || !Array.isArray(envelope.blobs)) return null
  const blobs = envelope.blobs.map((blob) => {
    if (!record(blob) || !(blob.data instanceof Uint8Array)) return null
    try {
      const value = decode(blob.data)
      return record(value) ? {data: blob.data, claimed: blob.cid, value, shape: only(blob, 'data cid')} : null
    } catch { return null }
  })
  if (!blobs.some((b) => b?.value.type === 'Ref' || b?.value.type === 'Change')) return null
  if (req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/cbor' ||
      !only(envelope, 'blobs') || ![1, 2].includes(blobs.length)) return error('Expected a CBOR Change/Ref batch')

  const signed = blobs.map((b) => {
    if (!b?.shape || !(b.value.signer instanceof Uint8Array) || principalToString(b.value.signer) !== owner ||
        !(b.value.sig instanceof Uint8Array) || !verifyBlob(b.data) || !Buffer.from(b.data).equals(encode(b.value))) {
      return null
    }
    const cid = cidFromBytes(b.data).toString()
    return b.claimed === undefined || b.claimed === cid ? {cid, value: b.value} : null
  })
  if (signed.some((b) => !b)) return error('Invalid mount signer, signature or CID')
  const ref = signed.at(-1)?.value
  if (ref?.type !== 'Ref' || !only(ref, 'type signer sig ts genesisBlob path generation heads') ||
      (ref.generation !== undefined && ref.generation !== 0) || !Array.isArray(ref.heads) ||
      !['number', 'bigint'].includes(typeof ref.ts) || !Number.isSafeInteger(Number(ref.ts)) || Number(ref.ts) <= 0) {
    return error('Invalid public mount Ref')
  }
  const docs = await mounts
  const doc = docs.find((d) => d.path === ref.path)
  if (!doc || !linked(ref.genesisBlob, doc.genesis)) return error('Ref does not match a mounted document')
  if (doc.deleted) return error('Mount is already deleted', 409)

  if (signed.length === 1) {
    if (ref.heads.length) return error('Expected a tombstone with empty heads')
    doc.deleted = true
  } else {
    const next = signed[0]!
    const change = next.value
    if (change.type !== 'Change' || !only(change, 'type signer sig ts genesis deps depth body') ||
        !linked(change.genesis, doc.genesis) || !pointsTo(ref.heads, next.cid) || change.ts !== ref.ts) {
      return error('Change and Ref do not describe the same revision')
    }
    if (!pointsTo(change.deps, head(doc)) || change.depth !== doc.changes.length) {
      return error('Change does not extend the current mount head', 409)
    }
    const body = change.body
    const op = record(body) && Array.isArray(body.ops) && body.ops.length === 1 ? body.ops[0] : null
    const attr = record(op) && Array.isArray(op.attrs) && op.attrs.length === 1 ? op.attrs[0] : null
    if (!record(body) || !only(body, 'ops opCount') || body.opCount !== 1 ||
        !record(op) || !only(op, 'type attrs') || op.type !== 'SetAttributes' ||
        !record(attr) || !only(attr, 'key value') || !Array.isArray(attr.key) || attr.key.length !== 1 || attr.key[0] !== 'name' ||
        typeof attr.value !== 'string' || !attr.value.trim() || attr.value !== attr.value.trim() ||
        new TextEncoder().encode(attr.value).length > 256 || attr.value === doc.title) {
      return error('Expected exactly one mount title update')
    }
    doc.changes.push({id: next.cid, deps: [head(doc)]})
    doc.title = attr.value
  }
  doc.time = Number(ref.ts) // Seed wire time is in milliseconds.
  doc.writes++
  return api({})
}
