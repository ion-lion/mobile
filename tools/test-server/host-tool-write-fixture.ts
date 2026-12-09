// Loopback-only document store for host-tool-write.test.contract. Deliberately
// public test keys; the existing readonly hosts never use either key or path.
import {isDeepStrictEqual} from 'node:util'
import {CID} from 'multiformats/cid'
import {
  cidFromBytes, createChange, createChangeOps, keyPairFromPrivateKey,
  principalToString, signerFromKeyPair, verifyBlob, type DocumentOperation,
} from '../../src/crypto'
import {decode, encode} from '../../src/crypto/cbor'

const writer = keyPairFromPrivateKey(new Uint8Array(32).fill(65))
const agentOwner = keyPairFromPrivateKey(new Uint8Array(32).fill(66))
const start = Date.parse('2025-01-01T00:00:00Z')
const toolType = 'hm://hyper.media/tool'
const api = (json: unknown) => Response.json({json})
const error = (message: string, status: number) => Response.json({error: message}, {status})
const date = (ts: number) => new Date(ts).toISOString()
const principal = (bytes: unknown) => bytes instanceof Uint8Array ? principalToString(bytes) : ''
const config = {
  app: {owner: writer, path: '/tools-write-app', name: 'Writable weather app', listed: 'forecast', toolName: 'Writable forecast', pinned: true},
  agent: {owner: agentOwner, path: '/tools-write-agent', name: 'Writable research agent', listed: 'lookup', toolName: 'Writable lookup', pinned: false},
} as const

type Kind = keyof typeof config
type Blob = {cid?: string; data: Uint8Array}
type Block = {id: string; type: string; link?: string; text?: string; attributes?: {view: string}; revision: string}
type History = {id: string; deps: string[]; createTime: string}
const pathRef = (account: string, path: string) => `hm://${account}${path}`
const configRef = ({owner, path}: (typeof config)[Kind]) => pathRef(owner.accountId, path)
const kinds: Kind[] = ['app', 'agent']
export const hostToolWriteFixture = {appRef: configRef(config.app), agentRef: configRef(config.agent), writer}

async function seedHost(kind: Kind) {
  const spec = config[kind]
  const {path, name, listed, toolName} = spec
  const account = spec.owner.accountId
  const ref = configRef(spec)
  const signer = signerFromKeyPair(spec.owner)
  const blobs = new Map<string, Uint8Array>()
  const signChange = async (ops: DocumentOperation[], previous?: CID) => {
    const item = await createChange(createChangeOps({ops, ...(previous ? {genesisCid: previous, deps: [previous], depth: 1} : {}),
      timestampMs: start + (previous ? 1 : 0)}).unsignedBytes, signer)
    blobs.set(String(item.cid), item.bytes)
    return item.cid
  }
  const type = `hm://hyper.media/${kind}`
  const metaOp = (type: string, name: string): DocumentOperation => ({type: 'SetAttributes', attrs: [
    {key: ['type'], value: type}, {key: ['name'], value: name},
  ]})
  const earlier = await signChange([metaOp(toolType, `${toolName} (earlier)`)])
  const latest = await signChange([metaOp(toolType, toolName)], earlier)
  const spare = await signChange([metaOp(toolType, 'Writable companion')])
  const listedLink = `${ref}/${listed}`
  const spareLink = `${ref}/companion`
  const firstLink = listedLink + (spec.pinned ? `?v=${earlier}` : '')
  const prose = `${name} fixture body`
  const genesis = String(await signChange([
    metaOp(type, name), {type: 'MoveBlocks', parent: '', blocks: ['body0000', 'tool0000']},
    {type: 'ReplaceBlock', block: {id: 'body0000', type: 'Paragraph', text: prose}},
    {type: 'ReplaceBlock', block: {id: 'tool0000', type: 'Embed', link: firstLink, view: 'Card'}},
  ]))
  let grant: {id: string; issuer: string; account: string; delegate: string; path: string; role: string; isExact: boolean} | undefined
  if (kind === 'agent') {
    const unsigned = {type: 'Capability', signer: signer.principal, delegate: signerFromKeyPair(writer).principal,
      path, role: 'WRITER', ts: start, sig: new Uint8Array(64)}
    const data = encode({...unsigned, sig: await signer.sign(encode(unsigned))})
    const id = String(cidFromBytes(data))
    blobs.set(id, data)
    grant = {id, issuer: account, account, delegate: writer.accountId, path, role: 'WRITER', isExact: true}
  }
  const document = (path: string, name: string, type: string, version: string, genesis: string, blocks: Block[], ts: number) => ({
    account, path, version, genesis, generationInfo: {generation: 0}, visibility: 'PUBLIC', authors: [account],
    metadata: {type, name}, updateTime: date(ts), content: blocks.map((block) => ({block})),
  })
  const initial = document(path, name, type, genesis, genesis, [
    {id: 'body0000', type: 'Paragraph', text: prose, revision: genesis},
    {id: 'tool0000', type: 'Embed', link: firstLink, attributes: {view: 'Card'}, revision: genesis},
  ], start)
  const snapshots = new Map([[genesis, initial]])
  const children = new Map([
    [listedLink, [document(`${path}/${listed}`, toolName, toolType, String(latest), String(earlier), [], start + 1),
      document(`${path}/${listed}`, `${toolName} (earlier)`, toolType, String(earlier), String(earlier), [], start)]],
    [spareLink, [document(`${path}/companion`, 'Writable companion', toolType, String(spare), String(spare), [], start)]],
  ])
  return {ref, genesis, grant, blobs, snapshots, children, document: initial, listedLink, spareLink,
    versions: [String(earlier), String(latest)], history: [{id: genesis, deps: [], createTime: date(start)}] as History[],
    position: undefined as {id: string; head: string; ref: number[]} | undefined,
    attempts: 0, accepted: 0, failNext: false,
  }
}

type Host = Awaited<ReturnType<typeof seedHost>>
const hosts = {app: await seedHost('app'), agent: await seedHost('agent')}
const byRef = (ref: unknown) => kinds.map((kind) => hosts[kind]).find((host) => host.ref === ref)
const cbor = (req: Request) => req.arrayBuffer().then((bytes) => decode<any>(new Uint8Array(bytes)))

async function control(req: Request, kind: Kind, action: string) {
  const body = await req.json()
  if (action === 'reset') {
    hosts[kind] = await seedHost(kind)
    hosts[kind].failNext = body.failNext === true
    return api({})
  }
  const host = hosts[kind]
  // Assert exact saved links, publish counts, and preservation of unrelated prose.
  const alias = (link: string) => link === host.listedLink ? 'latest' : link === host.spareLink ? 'companion' :
    link === `${host.listedLink}?v=${host.versions[0]}` ? 'earlier-pin' : link === `${host.listedLink}?v=${host.versions[1]}` ? 'latest-pin' : link
  const links = host.document.content.flatMap(({block}) => block.link ? [alias(block.link)] : [])
  const actual = {links, attempts: host.attempts, accepted: host.accepted}
  const bodyPreserved = isDeepStrictEqual(host.document.content[0], host.snapshots.get(host.genesis)!.content[0])
  return Response.json(actual, {status: bodyPreserved && isDeepStrictEqual(body, actual) ? 200 : 409})
}

function prepare(host: Host, input: any) {
  const doc = host.document
  const id = input?.changes?.[0]?.op?.value?.blockId
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{8}$/.test(id) || doc.content.some(({block}) => block.id === id) ||
    input.baseVersion !== doc.version || (input.capability ?? undefined) !== host.grant?.id ||
    !isDeepStrictEqual(input.changes, [
      {op: {case: 'moveBlock', value: {blockId: id, parent: '', leftSibling: doc.content.at(-1)!.block.id}}},
      {op: {case: 'replaceBlock', value: {id, type: 'Embed', link: host.spareLink, attributes: {view: 'Card'}}}},
    ])) return error('Invalid fixture insertion', 422)
  // Synthetic placement token, not an RGA implementation. Publish verifies it is signed back unchanged.
  const ref = [doc.content.length]
  host.position = {id, head: doc.version, ref}
  const move = {type: 'MoveBlocks' as const, parent: '', blocks: [id], ref}
  const {unsignedBytes} = createChangeOps({genesisCid: CID.parse(host.genesis), deps: [CID.parse(doc.version)],
    timestampMs: start, ops: [move]})
  return Response.json({json: {unsignedChange: [...unsignedBytes]}, meta: {values: {unsignedChange: [['typed-array', 'Uint8Array']]}}})
}

function publish(host: Host, items: {blob: Blob; cid: string; value: any}[], ref: any) {
  host.attempts++
  const doc = host.document
  const change = items.find(({value}) => value?.type === 'Change')
  const proof = items.find(({value}) => value?.type === 'Capability')
  const deps = [doc.version]
  const valid = items.length === (host.grant ? 3 : 2) && items.every(({blob, cid}) => cid && (blob.cid === undefined || blob.cid === cid) && verifyBlob(blob.data))
  if (!valid || !change || principal(ref.signer) !== writer.accountId || principal(change.value.signer) !== writer.accountId ||
    (ref.capability ? String(ref.capability) : undefined) !== host.grant?.id || proof?.cid !== host.grant?.id ||
    ref.visibility || (ref.generation ?? 0) !== 0 || String(ref.genesisBlob) !== host.genesis ||
    !Array.isArray(ref.heads) || !isDeepStrictEqual(ref.heads.map(String), [change.cid]) ||
    String(change.value.genesis) !== host.genesis || !Array.isArray(change.value.deps) ||
    !isDeepStrictEqual(change.value.deps.map(String), deps) || change.value.depth !== host.history.length ||
    ref.ts !== change.value.ts || !Number.isSafeInteger(Number(ref.ts)) || Number(ref.ts) <= Date.parse(doc.updateTime))
    return error('Invalid signed fixture write', 422)
  const ops = change.value.body?.ops
  if (!Array.isArray(ops) || ops.length !== change.value.body.opCount) return error('Invalid fixture operations', 422)
  const head = change.cid
  const existing = doc.content.find(({block}) => block.link?.split('?')[0] === host.listedLink)?.block
  const permitted = [host.listedLink, ...host.versions.map((version) => `${host.listedLink}?v=${version}`)]
  const card = (id: string, link: string) => ({id, type: 'Embed', link, view: 'Card'})
  let content = doc.content
  if (existing && ops.length === 1 && isDeepStrictEqual(ops[0], {type: 'DeleteBlocks', blocks: [existing.id]})) {
    content = content.filter(({block}) => block.id !== existing.id)
  } else if (existing && ops.length === 1 && permitted.includes(ops[0]?.block?.link) &&
    isDeepStrictEqual(ops[0], {type: 'ReplaceBlock', block: card(existing.id, ops[0].block.link)})) {
    content = content.map((node) => node.block.id === existing.id ? {block: {...existing, link: ops[0].block.link, revision: head}} : node)
  } else if (host.position?.head === doc.version && !content.some(({block}) => block.link === host.spareLink) &&
    isDeepStrictEqual(ops, [
      {type: 'MoveBlocks', parent: '', blocks: [host.position.id], ref: host.position.ref},
      {type: 'ReplaceBlock', block: card(host.position.id, host.spareLink)},
    ])) {
    content = [...content, {block: {id: host.position.id, type: 'Embed', link: host.spareLink, attributes: {view: 'Card'}, revision: head}}]
  } else return error('Unexpected fixture mutation', 422)
  if (host.failNext) {
    host.failNext = false
    return error('Synthetic write unavailable; nothing applied', 503)
  }
  const createTime = date(Number(ref.ts))
  host.accepted++
  host.document = {...doc, version: head, updateTime: createTime, content}
  host.snapshots.set(head, host.document)
  host.history.unshift({id: head, deps, createTime})
  for (const {blob, cid} of items) host.blobs.set(cid, blob.data)
  return api({cids: items.map(({cid}) => cid)})
}

/** Return null for unrelated requests, preserving the existing fixtures and read-only proxy. */
export async function routeHostToolWriteFixture(req: Request, url: URL): Promise<Response | null> {
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) return null
  if (req.method === 'POST') {
    const command = /^\/host-tool-write-fixture\/(app|agent)\/(reset|expect)$/.exec(url.pathname)
    if (command) return control(req, command[1] as Kind, command[2]!)
    if (url.pathname === '/api/PrepareDocumentChange') {
      const input = await cbor(req.clone()).catch(() => null)
      const host = byRef(pathRef(input?.account, input?.path))
      return host ? prepare(host, input) : null
    }
    if (url.pathname === '/api/PublishBlobs') {
      const input = await cbor(req.clone()).catch(() => null)
      if (!Array.isArray(input?.blobs)) return null
      const items = input.blobs.map((blob: Blob) => {
        let value: any
        try { if (blob?.data instanceof Uint8Array) value = decode(blob.data) } catch {}
        // The publish envelope permits omitting CID (the shared Ref builder does).
        const cid = blob?.data instanceof Uint8Array ? String(cidFromBytes(blob.data)) : ''
        return {blob, cid, value}
      })
      const refs = items.filter(({value}: any) => value?.type === 'Ref')
      for (const {value} of refs) {
        const host = byRef(pathRef(principal(value.space ?? value.signer), value.path))
        if (host) return refs.length === 1 ? publish(host, items, value) : error('Expected a single fixture Ref', 422)
      }
    }
    return null
  }
  if (req.method !== 'GET') return null
  if (url.pathname.startsWith('/ipfs/')) {
    for (const kind of kinds) {
      const data = hosts[kind].blobs.get(url.pathname.slice('/ipfs/'.length))
      if (data) return new Response(data, {headers: {'Content-Type': 'application/cbor'}})
    }
  }
  if (url.pathname === '/api/Query') {
    const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
    if (include?.mode !== 'Children') return null
    const ref = pathRef(include.space, include.path)
    const host = byRef(ref)
    if (host) return api({results: [...host.children.values()].map(([doc]) => ({
      id: {uid: doc!.account, path: doc!.path.slice(1).split('/')}, metadata: doc!.metadata, visibility: doc!.visibility,
    }))})
    if (kinds.some((kind) => hosts[kind].children.has(ref))) return api({results: []})
  }
  if (url.pathname === '/api/ListChanges' || url.pathname === '/api/ListCapabilities') {
    const host = byRef(url.searchParams.get('targetId'))
    if (host) return url.pathname.endsWith('ListChanges') ? api({latestVersion: host.document.version, changes: host.history}) :
      api({capabilities: host.grant ? [host.grant] : []})
  }
  if (['/api/Resource', '/api/DocumentInfo', '/api/ResourceMetadata'].includes(url.pathname)) {
    const [ref, query] = (url.searchParams.get('id') ?? '').split('?')
    const host = byRef(ref)
    const children = kinds.map((kind) => hosts[kind].children.get(ref!)).find(Boolean)
    if (!host && !children) return null
    const pin = new URLSearchParams(query).get('v')
    const doc = host ? (pin ? host.snapshots.get(pin) : host.document) : (pin ? children!.find((child) => child.version === pin) : children![0])
    if (!doc) return error('Unknown fixture revision', 404)
    if (url.pathname === '/api/DocumentInfo') return api({type: 'document', id: {uid: doc.account, path: doc.path.slice(1).split('/')}, version: doc.version})
    if (url.pathname === '/api/ResourceMetadata') return api({metadata: doc.metadata})
    return api({type: 'document', document: doc})
  }
  return null
}
