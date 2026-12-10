import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes, verifyBlob} from '../../src/crypto/blob'
import {decode} from '../../src/crypto/cbor'
import {profileAccount} from './profile-fixture'

const prefix = `hm://${profileAccount}/create-document-fixture`
const parentPath = '/create-document-fixture'
const parentVersion = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const api = (json: unknown) => Response.json({json})
type Published = {version: string; cids: string[]; metadata: Record<string, string>; content: unknown[]}
const children = new Map<string, Published>()

export async function handleCreationFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname === '/creation-fixture/reset') {
    children.clear()
    return api({})
  }
  if (req.method === 'POST' && url.pathname === '/api/PublishNewDocument') {
    try {
      const {blobs} = decode<{blobs: {cid: string; data: Uint8Array}[]}>(new Uint8Array(await req.arrayBuffer()))
      if (blobs.length !== 2 || !blobs.every(({cid, data}) => cidFromBytes(data).toString() === cid && verifyBlob(data))) {
        return Response.json({error: 'Expected two valid signed blobs'}, {status: 422})
      }
      const [change, ref] = blobs.map(({data}) => decode<Record<string, any>>(data))
      const cids = blobs.map(({cid}) => cid)
      const path = ref?.path
      if (change?.type !== 'Change' || ref?.type !== 'Ref' || typeof path !== 'string' ||
          !/^\/create-document-fixture\/[a-z0-9_-]+$/.test(path) ||
          ![change, ref].every((blob) => base58btc.encode(blob.signer) === profileAccount) ||
          base58btc.encode(ref.space ?? ref.signer) !== profileAccount || String(ref.genesisBlob) !== cids[0] ||
          ref.heads?.map(String).join(',') !== cids[0]) return Response.json({error: 'Invalid creation payload'}, {status: 422})
      const previous = children.get(path)
      if (previous) return previous.cids.join(',') === cids.join(',') ? api({cids}) : Response.json({error: 'Address occupied'}, {status: 409})
      const metadata: Record<string, string> = {}
      const content = []
      for (const operation of change.body.ops) {
        if (operation.type === 'SetAttributes') {
          for (const {key, value} of operation.attrs) if (['name', 'summary', 'icon', 'cover'].includes(key[0])) metadata[key[0]] = value
        } else if (operation.type === 'ReplaceBlock') {
          const {id, type, ...attributes} = operation.block
          content.push({block: {id, type, attributes}})
        }
      }
      if (!metadata.name) return Response.json({error: 'Missing title'}, {status: 422})
      children.set(path, {version: cids[0]!, cids, metadata, content})
      return api({cids})
    } catch {
      return Response.json({error: 'Invalid creation envelope'}, {status: 422})
    }
  }
  if (req.method !== 'GET') return null
  const target = url.searchParams.get('id') ?? ''
  if (target === prefix || target.startsWith(`${prefix}/`)) {
    const path = target.slice(`hm://${profileAccount}`.length)
    const id = {uid: profileAccount, path: path.slice(1).split('/')}
    const doc = path === parentPath ? {version: parentVersion, metadata: {name: 'Creation fixture'}, content: []} : children.get(path)
    if (url.pathname === '/api/Resource') return api(doc ? {type: 'document', id, document: {
      account: profileAccount, path, metadata: doc.metadata, content: doc.content, version: doc.version,
      genesis: doc.version, authors: [profileAccount],
    }} : {type: 'not-found', id})
    if (url.pathname === '/api/DocumentInfo') return api(doc ? {type: 'document', id, version: doc.version} : {type: 'not-found', id})
  }
  if (url.pathname === '/api/Query') {
    const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
    const path = String(include?.path ?? '').replace(/^\//, '')
    if (include?.space === profileAccount && (path === parentPath.slice(1) || path.startsWith(`${parentPath.slice(1)}/`))) {
      const rows = path === parentPath.slice(1) ? [...children].map(([child, doc]) => ({
        id: {uid: profileAccount, path: child.slice(1).split('/')}, metadata: doc.metadata, version: doc.version, authors: [profileAccount],
      })) : []
      return api({results: rows})
    }
  }
  return null
}
