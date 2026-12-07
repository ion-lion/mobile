import {cidFromBytes, verifyBlob} from '../../src/crypto/blob'
import {decode} from '../../src/crypto/cbor'
import {base58btc} from 'multiformats/bases/base58'
import {profileAccount} from './profile-fixture'

const path = '/doc-attributes-fixture'
const id = `hm://${profileAccount}${path}`
const genesis = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const initial = {name: 'Attributes fixture', summary: 'Original summary', details: {count: 0, enabled: false}}
const content = [{block: {id: 'body', type: 'Paragraph', text: 'Keep this body.'}}]
const api = (json: unknown) => Response.json({json})
let version: string, metadata: typeof initial, chain: {id: string; deps: string[]}[]
function reset() { version = genesis; metadata = structuredClone(initial); chain = [{id: genesis, deps: []}] }
reset()

export async function handleAttributesFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname === '/attributes-fixture/reset') { reset(); return api({}) }
  if (req.method === 'GET') {
    const ref = url.searchParams.get('id')
    if (url.pathname === '/api/Resource' && (ref === id || ref === `${id}?v=${genesis}`)) {
      return api({type: 'document', document: {account: profileAccount, path, content, genesis, version: ref === id ? version : genesis,
        metadata: ref === id ? metadata : initial, visibility: 'PUBLIC', generationInfo: {generation: '1'}, authors: [profileAccount]}})
    }
    if (url.pathname === '/api/ListCapabilities' && url.searchParams.get('targetId') === id) return api({capabilities: []})
    if (url.pathname === '/api/ListChanges' && url.searchParams.get('targetId') === id) return api({latestVersion: version, changes: chain})
    return null
  }
  if (req.method !== 'POST' || url.pathname !== '/api/PublishBlobs') return null
  try {
    const {blobs} = decode<{blobs: {data: Uint8Array}[]}>(new Uint8Array(await req.clone().arrayBuffer()))
    const entries = blobs.map(({data}) => ({data: new Uint8Array(data), blob: decode<Record<string, any>>(new Uint8Array(data))}))
    const ref = entries.find(e => e.blob.type === 'Ref')?.blob
    if (ref?.path !== path) return null
    const change = entries.find(e => e.blob.type === 'Change')
    if (entries.length !== 2 || !change || !entries.every(e => verifyBlob(e.data) && base58btc.encode(e.blob.signer) === profileAccount)) throw Error('Invalid signature or envelope')
    const head = cidFromBytes(change.data).toString()
    if (head === version) return api({})
    if (String(ref.heads) !== head || String(change.blob.deps) !== version || String(change.blob.genesis) !== genesis || ref.generation !== 1) throw Error('Wrong history or target')
    const next = structuredClone(metadata)
    for (const op of change.blob.body.ops) {
      if (op.type !== 'SetAttributes') throw Error('Unexpected body operation')
      for (const {key, value} of op.attrs) {
        if (key.length === 1 && (key[0] === 'name' || key[0] === 'summary') && typeof value === 'string') next[key[0] as 'name'|'summary'] = value
        else throw Error('Unexpected test edit')
      }
    }
    chain = [...chain, {id: head, deps: [version]}]
    metadata = next
    version = head
    return api({})
  } catch { return Response.json({error: 'Invalid metadata change'}, {status: 422}) }
}
