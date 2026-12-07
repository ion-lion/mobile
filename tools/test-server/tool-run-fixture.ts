import {isDeepStrictEqual} from 'node:util'
import {encodeBlob, verifyBlob} from '../../src/crypto/blob'
import {decode, encode} from '../../src/crypto/cbor'
import {principalToString} from '../../src/crypto/primitives'

// Throwaway keyB64 from the existing activity Contract, never a real identity.
const caller = 'z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z'
const site = `hm://${caller}`
const appPath = '/tool-run-fixture'
const appId = site + appPath
const toolPaths = ['/hello', '/count'] as const
const head = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const previous = encodeBlob('previous hello publication').cid.toString()
const hostVersion = encodeBlob('fixture app publication').cid.toString()
const schema = encodeBlob({
  type: 'hm://hyper.media/struct',
  properties: {count: {required: true, value: {type: 'hm://hyper.media/integer', minimum: 1}}},
})
const rpcPath = '/tool-run-environment/api/message'
const epoch = Date.parse('2026-01-01T12:00:00Z')
let stopped = false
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

export async function handleToolRunFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname === '/tool-run-fixture/reset') {
    const body = await req.json()
    stopped = body.stopped === true
    rpc = []
    reads = new Set()
    return Response.json({ok: true})
  }
  if (req.method === 'POST' && url.pathname === '/tool-run-fixture/assert') {
    const {actions, resources = []} = await req.json()
    const ok = isDeepStrictEqual(rpc, actions) && resources.every((resource: string) => reads.has(resource))
    return Response.json({ok, actions: rpc, resources: [...reads]}, {status: ok ? 200 : 409})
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
          id: 'fixture-call-1', appId, toolId: action.toolId, caller, toolVersion: head, durationMs: 7, output: 'Hello from the fixture',
        }})
      }
      return reject('unexpected action or input')
    } catch {
      return reject('unreadable envelope')
    }
  }
  if (req.method !== 'GET') return null
  if (url.pathname === '/api/Query' && url.searchParams.get('includes')?.includes(appPath)) return json({results: []})
  if (url.pathname === '/api/GetCID' && url.searchParams.get('cid') === schema.cid.toString()) return json({value: schema.value})
  const id = url.searchParams.get('id')
  if (url.pathname === '/api/Account' && id === caller)
    return json({type: 'account', id: {uid: caller}, metadata: {name: 'Tool fixture author'}})
  if (url.pathname !== '/api/Resource' || !id) return null
  const document = (path: string, version: string, metadata: Record<string, unknown>, content: unknown[] = []) =>
    json({type: 'document', document: {account: caller, path, version, metadata, authors: [caller], content}})
  if (id === appId) {
    reads.add('app')
    return document(appPath, hostVersion, {
      name: 'Tool fixture app', type: 'hm://hyper.media/app', appEnvironmentUrl: `${url.origin}/tool-run-environment`,
    }, toolPaths.map((name, i) => ({block: {id: `tool-${i}`, type: 'Embed', link: appId + name}})))
  }
  const isPinned = id === `${appId}/hello?v=${previous}`
  if (id === `${appId}/hello` || isPinned) {
    reads.add(isPinned ? 'pinned' : 'hello')
    return document(`${appPath}/hello`, isPinned ? previous : head, {
      name: 'Hello tool', type: 'hm://hyper.media/tool', code: 'export default () => "Hello from the fixture"',
    })
  }
  if (id === `${appId}/count`) {
    reads.add('count')
    return document(`${appPath}/count`, head, {
      name: 'Count tool', type: 'hm://hyper.media/tool', inputSchema: `ipfs://${schema.cid}`,
    })
  }
  // Do not proxy any unexpected identifier within this synthetic publication tree.
  if (id.startsWith(`${appId}/`) || id.startsWith(`${appId}?`)) return json({type: 'not-found'})
  return null
}
