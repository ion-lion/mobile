// Create-tool Contract tests: select http://localhost:4790 (not 127.0.0.1) as the Seed server.
// Import the same synthetic signer as me.test.contract: "abandon" eleven times, then "about".
// Owner: z6MkqqiSjqcT9NasDUXiymyB8kpgz6h3CNQaghGAoXsaYJ2f; open its hm:// root, /tool-app, or /tool-agent.
// Start each test with request POST "/create-tool-fixture/reset" {} as fixture (runner uses 127.0.0.1).
// Name "Taken Tool" collides at every destination; "Fail Tool" always returns HTTP 503 without writing.
// Alternatively reset with {"scenario":"failure"} to refuse any valid publish until the next reset.
// POST "/create-tool-fixture/state" {} returns {attempts, published} (HM IDs of successful creates).

import {base58btc} from 'multiformats/bases/base58'
import {CID} from 'multiformats/cid'
import {create as digest} from 'multiformats/hashes/digest'
import {cidFromBytes, encodeBlob, verifyBlob} from '../../src/crypto/blob'
import {decode} from '../../src/crypto/cbor'
import {sha256} from '../../src/crypto/primitives'

const OWNER = 'z6MkqqiSjqcT9NasDUXiymyB8kpgz6h3CNQaghGAoXsaYJ2f'
const ROOT = `hm://${OWNER}`
const TOOL = 'hm://hyper.media/tool'
const FILE = 'bafkreieg32qec3ajsorhe4xhyatx6pxhjvqa7at5jsmwvp5xti2mekhoj4'
const DIR = 'bafybeicn7oky3oaxeega6pl4n6w6rmvwhdtik4pjw2fxbmvxczvidzz2uq'
const EPOCH = Date.UTC(2025, 0, 1)
const api = (json: unknown) => Response.json({json})
const error = (status: number, message: string) => Response.json({error: message}, {status})

type Block = {id: string; type: string; text: string; link?: string; attributes?: {view: string}}
type ChangeInfo = {id: string; deps: string[]; createTime: string}
type Doc = {
  account: string; path: string; version: string; genesis: string; generationInfo: {generation: number};
  metadata: Record<string, string>; authors: string[]; content: {block: Block}[]; updateTime: string;
}
type Entry = {document: Doc; changes: ChangeInfo[]}

function entry(path: string, metadata: Doc['metadata'], content: Doc['content'] = [],
  version = encodeBlob({fixture: 'create-tool', path}).cid.toString(), time = EPOCH): Entry {
  const updateTime = new Date(time).toISOString()
  return {
    document: {account: OWNER, path, version, genesis: version, generationInfo: {generation: time},
      metadata, authors: [OWNER], content, updateTime},
    changes: [{id: version, deps: [], createTime: updateTime}],
  }
}

function initialState(fail = false) {
  const docs = new Map<string, Entry>()
  for (const [path, name, type] of [
    ['', 'Tool Fixture Owner', ''],
    ['/tool-app', 'Tool Fixture App', 'hm://hyper.media/app'],
    ['/tool-agent', 'Tool Fixture Agent', 'hm://hyper.media/agent'],
  ] as const) {
    docs.set(path, entry(path, type ? {name, type} : {name}, [
      {block: {id: 'intro', type: 'Paragraph', text: `Welcome to ${name}.`}},
    ]))
    const taken = `${path}/taken-tool`
    docs.set(taken, entry(taken, {name: 'Taken Tool'})) // Occupied even without a host Card.
  }
  return {docs, fail, attempts: 0, published: [] as string[]}
}
let state = initialState()

export async function createToolFixtureControl(req: Request, url: URL): Promise<Response | null> {
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || req.method !== 'POST') return null
  if (url.pathname === '/create-tool-fixture/reset') {
    const {scenario} = await req.json()
    if (scenario !== undefined && scenario !== 'failure') return error(400, 'Unknown create-tool fixture scenario')
    state = initialState(scenario === 'failure')
  } else if (url.pathname !== '/create-tool-fixture/state') return null
  return Response.json({attempts: state.attempts, published: state.published})
}

const pathOf = (id: unknown) => typeof id === 'string' && (id === ROOT || id.startsWith(`${ROOT}/`))
  ? id.slice(ROOT.length) : null
const idOf = (d: Doc) => ({uid: OWNER, path: d.path.split('/').slice(1), version: d.version})

// Return null for other accounts so the existing localhost read fixture still owns them, including config.
export function readCreateToolFixture(url: URL): Response | null {
  const id = url.searchParams.get('id')
  if (url.pathname === '/api/Account' && id === OWNER) {
    const {document} = state.docs.get('')!
    return api({type: 'account', id: idOf(document), metadata: document.metadata})
  }
  if (url.pathname === '/api/Query') {
    const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
    if (include?.space !== OWNER) return null
    const paths = [...state.docs.keys()].filter(path => path.startsWith(`${include.path}/`) &&
      (include.mode === 'AllDescendants' || !path.slice(include.path.length + 1).includes('/')))
    return api({results: paths.map(path => {
      const {document: d} = state.docs.get(path)!
      return {id: idOf(d), metadata: d.metadata, authors: d.authors, updateTime: d.updateTime}
    })})
  }
  const target = url.searchParams.get('targetId')
  const path = pathOf(id ?? target)
  if (path === null) return null
  const current = state.docs.get(path)
  if (url.pathname === '/api/ListCapabilities') return api({capabilities: []})
  if (!current) return api({type: 'not-found'})
  const {document, changes} = current
  switch (url.pathname) {
    case '/api/Resource': return api({type: 'document', document})
    case '/api/ResourceMetadata': return api({metadata: document.metadata})
    case '/api/DocumentInfo': return api({type: 'document', id: idOf(document), version: document.version})
    case '/api/ListChanges': return api({latestVersion: document.version, changes})
    default: return null
  }
}

type Wire = {
  type: string; signer: Uint8Array; ts: number | bigint; path?: string; heads?: CID[]; genesisBlob?: CID;
  genesis?: CID; deps?: CID[]; depth?: number; generation?: number; space?: Uint8Array;
  visibility?: string; capability?: CID;
  body?: {ops: {type: string; attrs?: {key: string[]; value: string}[];
    block?: Block & {view?: string}; blocks?: string[]; parent?: string}[]; opCount: number};
}

function signedChangeRef(blobs: {cid?: string; data: Uint8Array}[], offset: number) {
  const a = blobs[offset]!, b = blobs[offset + 1]!
  const cid = cidFromBytes(a.data).toString()
  const change = decode<Wire>(a.data), ref = decode<Wire>(b.data)
  if (a.cid !== cid || (b.cid !== undefined && b.cid !== cidFromBytes(b.data).toString()) ||
      change.type !== 'Change' || ref.type !== 'Ref' || !verifyBlob(a.data) || !verifyBlob(b.data) ||
      [change, ref].some(blob => base58btc.encode(blob.signer) !== OWNER) ||
      ref.space !== undefined || ref.capability !== undefined || ref.visibility !== undefined ||
      ref.heads?.length !== 1 || String(ref.heads[0]) !== cid || change.ts !== ref.ts ||
      !Number.isSafeInteger(Number(change.ts)) || Number(change.ts) <= 0 ||
      !Array.isArray(change.body?.ops) || change.body.opCount !== change.body.ops.length)
    throw new Error('Expected an owner-signed Change/Ref pair')
  return {cid, change, ref, ops: change.body.ops, time: Number(change.ts)}
}

// One blob is the original read fixture's comment. This fixture exclusively handles tool batches.
export async function publishCreateToolFixture(req: Request): Promise<Response | null> {
  const current = state
  try {
    const {blobs} = decode<{blobs?: {cid?: string; data: Uint8Array}[]}>(new Uint8Array(await req.arrayBuffer()))
    if (!Array.isArray(blobs) || blobs.length === 1) return null
    current.attempts++
    if (blobs.length !== 4 && blobs.length !== 6) return error(400, 'Expected starter code and signed tool (+ host) blobs')
    for (const [i, code, cid] of [[0, 0x55, FILE], [1, 0x70, DIR]] as const) {
      const blob = blobs[i]!
      if (blob.cid !== cid || CID.createV1(code, digest(0x12, sha256(blob.data))).toString() !== cid)
        return error(422, 'Unexpected starter code blob')
    }
    const child = signedChangeRef(blobs, 2)
    const path = child.ref.path ?? ''
    if (!/^\/(?:tool-(?:app|agent)\/)?[a-z0-9_-]+$/.test(path) || child.change.genesis || child.change.deps ||
        String(child.ref.genesisBlob) !== child.cid || child.ref.generation !== child.time)
      return error(422, 'Expected a new tool under a fixture destination')
    if (current.docs.has(path)) return error(409, 'Tool path already occupied')
    const [set] = child.ops
    if (child.ops.length !== 1 || set?.type !== 'SetAttributes' || set.attrs?.length !== 4 ||
        set.attrs.some(a => a.key?.length !== 1 || typeof a.value !== 'string'))
      return error(422, 'Expected tool metadata operations')
    const metadata = Object.fromEntries(set.attrs.map(a => [a.key[0]!, a.value]))
    if (metadata.type !== TOOL || !metadata.name?.trim() || !metadata.summary?.trim() || metadata.code !== `ipfs://${DIR}`)
      return error(422, 'Incomplete starter tool metadata')

    const parent = path.slice(0, path.lastIndexOf('/'))
    let updatedHost: Entry | undefined
    if (parent) {
      const {document, changes} = current.docs.get(parent)!
      if (blobs.length !== 6) return error(422, 'Hosted tool requires a host update in the same batch')
      const host = signedChangeRef(blobs, 4)
      const [replace, move] = host.ops
      const block = replace?.block
      if (host.ref.path !== parent || String(host.ref.genesisBlob) !== document.genesis ||
          host.ref.generation !== document.generationInfo.generation || String(host.change.genesis) !== document.genesis ||
          host.change.depth !== changes.length || host.change.deps?.length !== 1 ||
          String(host.change.deps[0]) !== document.version || host.time <= Date.parse(document.updateTime) ||
          host.ops.length !== 2 || replace?.type !== 'ReplaceBlock' || block?.type !== 'Embed' || !block.id ||
          block.link !== ROOT + path || block.view !== 'Card' || document.content.some(n => n.block.id === block.id) ||
          move?.type !== 'MoveBlocks' || move.parent !== '' || move.blocks?.length !== 1 || move.blocks[0] !== block.id)
        return error(422, 'Expected a single new Card on the current host version')
      const updateTime = new Date(host.time).toISOString()
      const card = {block: {id: block.id, type: 'Embed', text: '', link: block.link, attributes: {view: 'Card'}}}
      updatedHost = {
        document: {...document, version: host.cid, updateTime, content: [card, ...document.content]},
        changes: [...changes, {id: host.cid, deps: [document.version], createTime: updateTime}],
      }
    } else if (blobs.length !== 4) return error(422, 'Standalone tools do not update the root')

    if (current !== state) return error(409, 'Fixture reset during publish')
    if (current.fail || path.endsWith('/fail-tool')) return error(503, 'Create-tool fixture refused publish')
    current.docs.set(path, entry(path, metadata, [], child.cid, child.time))
    if (updatedHost) current.docs.set(parent, updatedHost)
    current.published.push(ROOT + path)
    return api({})
  } catch {
    return error(400, 'Invalid create-tool publish batch')
  }
}
