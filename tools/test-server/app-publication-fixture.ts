import {base58btc} from 'multiformats/bases/base58'
import {decode} from '../../src/crypto/cbor'
import {cidFromBytes, verifyBlob} from '../../src/crypto/index'
import {MOCK_AGENTS_ALT_URL} from '../mock-agents/settings'
import {directoryPage} from './directory-pages'
import {profileAccount as account} from './profile-fixture'

const root = `hm://${account}`
const parentVersion = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const expectedNames = new Map([['/projects/details-app', 'Details app'], ['/directory-app', 'Directory app']])
const api = (json: unknown) => Response.json({json})
type Metadata = {name: string; summary?: string; type?: string; appEnvironmentUrl?: string}
type Document = {account: string; path: string; metadata: Metadata; genesis: string; version: string; authors: string[]; content: unknown[]}
const docs = new Map<string, Document>()
let enabled = false
let latestRejection = ''

function seed(path: string, name: string) {
  docs.set(path, {account, path, metadata: {name}, genesis: parentVersion, version: parentVersion, authors: [account], content: []})
}

export async function handleAppPublicationFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname === '/app-publication-fixture/start') {
    enabled = true
    latestRejection = ''
    docs.clear()
    seed('', 'App test space')
    seed('/projects', 'Projects')
    return api({ok: true})
  }
  if (!enabled || url.hostname !== '127.0.0.1') return null
  if (req.method === 'POST' && url.pathname === '/app-publication-fixture/assert') {
    const {path} = await req.json() as {path: string}
    const ok = expectedNames.has(path) && docs.get(path)?.metadata.appEnvironmentUrl === MOCK_AGENTS_ALT_URL
    return Response.json({ok, latestRejection}, {status: ok ? 200 : 409})
  }
  if (req.method === 'POST' && url.pathname === '/app-publication-fixture/stop') {
    enabled = false
    return api({ok: true})
  }
  if (req.method === 'POST' && url.pathname === '/api/QueryDocuments') {
    const rows = [...docs.values()].filter(d => d.path).map(d => ({...d, path: d.path.slice(1).split('/')}))
    return Response.json(await directoryPage(req, new Map([[account, rows]])))
  }
  if (req.method === 'POST' && url.pathname === '/api/PublishBlobs') {
    const no = (message: string) => {
      latestRejection = message
      return Response.json({message}, {status: 422})
    }
    try {
      const {blobs} = decode<{blobs: {cid: string; data: Uint8Array}[]}>(new Uint8Array(await req.arrayBuffer()))
      if (blobs.length !== 2) return no('Expected one content Change and one Ref')
      const records = blobs.map(({cid, data}) => ({cid: cidFromBytes(data).toString(), claimedCid: cid, data, value: decode<Record<string, any>>(data)}))
      if (!records.every(({cid, claimedCid, data, value}) => (!claimedCid || cid === claimedCid) &&
        base58btc.encode(value.signer) === account && verifyBlob(data))) return no('Expected valid signatures from the selected identity')
      const ref = records.find(r => r.value.type === 'Ref')?.value
      const change = records.find(r => r.value.type === 'Change')
      if (!ref || !change || !expectedNames.has(ref.path) || docs.has(ref.path) ||
        base58btc.encode(ref.space ?? ref.signer) !== account || String(ref.genesisBlob) !== change.cid ||
        ref.heads?.length !== 1 || String(ref.heads[0]) !== change.cid) return no('Wrong destination or Ref head')
      const attributes: Record<string, string> = {}
      for (const op of change.value.body?.ops ?? []) {
        for (const attr of op.type === 'SetAttributes' ? op.attrs : []) {
          if (attr.key.length === 1 && typeof attr.value === 'string') attributes[attr.key[0]] = attr.value
        }
      }
      if (attributes.name !== expectedNames.get(ref.path) || attributes.summary !== 'Fixture description' ||
        attributes.type !== 'hm://hyper.media/app' || attributes.appEnvironmentUrl !== MOCK_AGENTS_ALT_URL)
        return no('Wrong app metadata or runtime')
      docs.set(ref.path, {account, path: ref.path, metadata: attributes as Metadata, genesis: change.cid,
        version: change.cid, authors: [account], content: []})
      return api({})
    } catch { return no('Invalid app publication') }
  }
  if (req.method !== 'GET') return null
  if (url.pathname === '/hm/api/config') return Response.json({registeredAccountUid: account})
  if (url.pathname === '/api/Account' && url.searchParams.get('id') === account) {
    return api({type: 'account', id: {uid: account}, metadata: docs.get('')?.metadata})
  }
  const id = url.searchParams.get('id') ?? url.searchParams.get('targetId') ?? ''
  if (id !== root && !id.startsWith(`${root}/`)) return null
  const document = docs.get(id.slice(root.length))
  switch (url.pathname) {
    case '/api/Resource': return api(document ? {type: 'document', document} : {type: 'not-found'})
    case '/api/ResourceMetadata': return api({metadata: document?.metadata})
    case '/api/DocumentInfo': return api({...document, activitySummary: {commentCount: 0}})
    case '/api/ListChanges': return api({changes: []})
    case '/api/Query': return api({results: []})
    default: return null
  }
}
