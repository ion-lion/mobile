import {isDeepStrictEqual} from 'node:util'
import {CID} from 'multiformats/cid'
import * as digest from 'multiformats/hashes/digest'
import {cidFromBytes, encodeBlob, verifyBlob} from '../../src/crypto/blob'
import {decode, encode} from '../../src/crypto/cbor'
import {principalToString, sha256, wireTimestamp} from '../../src/crypto/primitives'

// Throwaway keyB64 from the existing activity Contract, never a real identity.
const caller = 'z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z'
const site = `hm://${caller}`
const appPath = '/tool-run-fixture'
const appId = site + appPath
const toolPaths = ['/hello', '/count'] as const
const head = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const previous = encodeBlob('previous hello publication').cid.toString()
const helloPath = `${appPath}/hello`
const helloId = `${appId}/hello`
const source = 'export default () => "Hello from the fixture"'
const draftSource = 'export default ({count}: {count: number}) => count * 2'
const publishedName = 'Published fixture title'
// Real, single-file DAG-PB UnixFS directory, with an inline raw-leaf CID. Each field
// fits in one length byte for these fixed fixtures. We serve it, never execute it.
const code = (text: string) => {
  const data = new TextEncoder().encode(text)
  const leaf = CID.createV1(0x55, digest.create(0x12, sha256(data)))
  const name = new TextEncoder().encode('index.ts')
  const link = [0x0a, leaf.bytes.length, ...leaf.bytes, 0x12, name.length, ...name, 0x18, data.length]
  const dir = Uint8Array.from([0x12, link.length, ...link, 0x0a, 2, 8, 1])
  const cid = CID.createV1(0x70, digest.create(0x12, sha256(dir))).toString()
  return {text, cid, dag: {Data: {'/': {bytes: 'CAE'}}, Links: [{Name: 'index.ts', Hash: {'/': leaf.toString()}, Tsize: data.length}]}}
}
const helloCode = code(source)
const countCode = code('export default ({count}: {count: number}) => count')
const hostVersion = encodeBlob('fixture app publication').cid.toString()
const schema = encodeBlob({
  type: 'hm://hyper.media/struct',
  properties: {count: {required: true, value: {type: 'hm://hyper.media/integer', minimum: 1}}},
})
const rpcPath = '/tool-run-environment/api/message'
const epoch = Date.parse('2026-01-01T12:00:00Z')
let stopped = false
let publication: string | undefined
let writes: string[] = []
let rpc: string[] = []
let reads = new Set<string>()
const json = (value: unknown) => Response.json({json: value})
const cbor = (value: unknown, status = 200) =>
  new Response(encode(value) as BodyInit, {status, headers: {'Content-Type': 'application/cbor'}})

export function toolRunFixtureUrls(origin: string) {
  const base = `${origin}/hm/${caller}${appPath}`
  const route = (url: string) => `/d/${encodeURIComponent(url)}`
  return {hello: route(`${base}/hello`), pinned: route(`${base}/hello?v=${previous}`), count: route(`${base}/count`)}
}

async function publish(req: Request): Promise<Response | null> {
  const decoded = await req.clone().arrayBuffer().then(bytes => decode<{blobs: {cid?: string; data: Uint8Array}[]}>(new Uint8Array(bytes))).catch(() => null)
  if (!Array.isArray(decoded?.blobs)) return null
  const entries = decoded.blobs.map(entry => {
    try { return {...entry, blob: decode<Record<string, any>>(entry.data)} } catch { return {...entry, blob: undefined} }
  })
  const ref = entries.find(entry => entry.blob?.type === 'Ref')?.blob
  if (ref?.path !== helloPath) return null
  const index = writes.push('rejected') - 1
  const reject = () => Response.json({error: 'Expected one signed title-only tool publication extending the fixture tip'}, {status: 409})
  try {
    const change = entries.find(entry => entry.blob?.type === 'Change')
    if (publication || entries.length !== 2 || !change?.blob || req.headers.get('content-type') !== 'application/cbor' ||
        req.headers.get('accept') !== 'application/json' ||
        !entries.every(({data, blob}) => blob && verifyBlob(data) && principalToString(blob.signer) === caller)) return reject()
    const version = cidFromBytes(change.data).toString()
    const blob = change.blob
    if (change.cid !== version || String(blob.genesis) !== previous ||
        !isDeepStrictEqual(blob.deps?.map(String), [head]) || blob.depth !== 2 ||
        !isDeepStrictEqual(blob.body, {opCount: 1, ops: [{type: 'SetAttributes', attrs: [{key: ['name'], value: publishedName}]}]}) ||
        blob.ts !== ref.ts || !Number.isSafeInteger(blob.ts) || blob.ts < wireTimestamp(epoch) || blob.ts > wireTimestamp(epoch + 300_000) ||
        ref.space !== undefined || ref.capability !== undefined || ref.visibility !== undefined || ref.generation !== undefined ||
        String(ref.genesisBlob) !== previous || !isDeepStrictEqual(ref.heads?.map(String), [version])) return reject()
    publication = version
    writes[index] = 'PublishBlobs'
    return json({})
  } catch { return reject() }
}

export async function handleToolRunFixture(req: Request, url: URL): Promise<Response | null> {
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return null
  if (req.method === 'POST' && url.pathname === '/api/PublishBlobs') return publish(req)
  if (req.method === 'POST' && url.pathname === '/tool-run-fixture/reset') {
    const body = await req.json()
    stopped = body.stopped === true
    publication = undefined
    writes = []
    rpc = []
    reads = new Set()
    return Response.json({ok: true})
  }
  if (req.method === 'POST' && url.pathname === '/tool-run-fixture/assert') {
    const {actions, resources = [], publications = []} = await req.json()
    const ok = isDeepStrictEqual(rpc, actions) && isDeepStrictEqual(writes, publications) && resources.every((resource: string) => reads.has(resource))
    return Response.json({ok, actions: rpc, publications: writes, resources: [...reads]}, {status: ok ? 200 : 409})
  }
  if (url.pathname === rpcPath) {
    // Count even rejected requests, so a premature, malformed or extra call cannot pass a zero-call assertion.
    const index = rpc.push('rejected') - 1
    const reject = (reason: string) => cbor({_: 'Error', message: `Tool fixture: ${reason}`}, 400)
    if (req.method !== 'POST' || req.headers.get('content-type') !== 'application/cbor' || req.headers.get('accept') !== 'application/cbor')
      return reject('expected POST with CBOR')
    try {
      const bytes = new Uint8Array(await req.arrayBuffer())
      const {type, protocol, account, signer, action} = decode<Record<string, any>>(bytes)
      if (type !== 'AgentsAction' || protocol !== 3 || !verifyBlob(bytes) ||
          principalToString(account) !== caller || principalToString(signer) !== caller ||
          !Number.isSafeInteger(action?.ts) || action.ts < epoch || action.ts > epoch + 300_000 || action.appId !== appId)
        return reject('expected a signed action from the throwaway account for this app')
      if (!reads.has('app') || !reads.has('hello')) return reject('expected the directly read app and tool')
      if (action._ === 'GetAppRun' && Object.keys(action).length === 3) {
        rpc[index] = action._
        return cbor({_: 'AppRunResponse', run: stopped ? null : {appId}})
      }
      if (action._ === 'CallAppTool' && rpc[index - 1] === 'GetAppRun' && !stopped &&
          Object.keys(action).length === 5 && action.toolId === `${appId}/hello` && isDeepStrictEqual(action.input, {})) {
        rpc[index] = action._
        return cbor({_: 'AppToolCallResponse', call: {
          id: 'fixture-call-1', appId, toolId: action.toolId, caller, toolVersion: publication ?? head, durationMs: 7, output: 'Hello from the fixture',
        }})
      }
      if (action._ === 'TestAppTool' && action.toolId === helloId && Object.keys(action).length === 6 &&
          action.source === draftSource && action.publicConfig === undefined && isDeepStrictEqual(action.input, {count: 3})) {
        rpc[index] = action._
        return cbor({_: 'AppToolTestResponse', test: {durationMs: 4, output: 6, logs: 'Draft fixture log'}})
      }
      return reject('unexpected action or input')
    } catch {
      return reject('unreadable envelope')
    }
  }
  if (req.method !== 'GET') return null
  if (url.pathname === '/api/Query' && url.searchParams.get('includes')?.includes(appPath)) return json({results: []})
  for (const folder of [helloCode, countCode]) {
    if (url.pathname === `/ipfs/${folder.cid}/index.ts`) {
      reads.add(folder === helloCode ? 'hello-code' : 'count-code')
      return new Response(folder.text, {headers: {'Content-Type': 'text/plain; charset=utf-8'}})
    }
    if (url.pathname === `/ipfs/${folder.cid}.dagjson`) return Response.json(folder.dag)
  }
  if (url.pathname === '/api/GetCID' && url.searchParams.get('cid') === schema.cid.toString()) {
    reads.add('count-schema')
    return json({value: schema.value})
  }
  if (url.pathname === '/api/ListChanges' && url.searchParams.get('targetId') === helloId) {
    reads.add('hello-history')
    const changes = [
      {id: previous, deps: [], createTime: new Date(epoch - 2000).toISOString()},
      {id: head, deps: [previous], createTime: new Date(epoch - 1000).toISOString()},
    ]
    if (publication) changes.push({id: publication, deps: [head], createTime: new Date(epoch).toISOString()})
    return json({latestVersion: publication ?? head, changes})
  }
  const id = url.searchParams.get('id')
  if (url.pathname === '/api/Account' && id === caller)
    return json({type: 'account', id: {uid: caller}, metadata: {name: 'Tool fixture author'}})
  if (url.pathname !== '/api/Resource' || !id) return null
  const document = (path: string, version: string, metadata: Record<string, unknown>, content: unknown[] = [], genesis = version) =>
    json({type: 'document', document: {account: caller, path, version, genesis, generationInfo: {generation: 0}, metadata, authors: [caller], content}})
  if (id === appId) {
    reads.add('app')
    return document(appPath, hostVersion, {
      name: 'Tool fixture app', type: 'hm://hyper.media/app', appEnvironmentUrl: `${url.origin}/tool-run-environment`,
    }, toolPaths.map((name, i) => ({block: {id: `tool-${i}`, type: 'Embed', link: appId + name}})))
  }
  const isPinned = id === `${helloId}?v=${previous}` || id === `${helloId}?v=${head}` || (!!publication && id === `${helloId}?v=${publication}`)
  if (id === helloId || isPinned) {
    reads.add(isPinned ? 'pinned' : 'hello')
    const version = isPinned ? id.split('?v=')[1]! : publication ?? head
    return document(helloPath, version, {
      name: version === publication ? publishedName : 'Hello tool', type: 'hm://hyper.media/tool', code: `ipfs://${helloCode.cid}`,
    }, [], previous)
  }
  if (id === `${appId}/count`) {
    reads.add('count')
    return document(`${appPath}/count`, head, {
      name: 'Count tool', type: 'hm://hyper.media/tool', inputSchema: `ipfs://${schema.cid}`, code: `ipfs://${countCode.cid}`,
    })
  }
  // Do not proxy any unexpected identifier within this synthetic publication tree.
  if (id.startsWith(`${appId}/`) || id.startsWith(`${appId}?`)) return json({type: 'not-found'})
  return null
}
