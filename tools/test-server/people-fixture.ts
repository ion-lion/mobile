// US-SPACE-07. This path exists only on the loopback fixture. No request is forwarded.
import {base58btc} from 'multiformats/bases/base58'
import {verifyBlob} from '../../src/crypto/blob'
import {decode} from '../../src/crypto/cbor'
import {profileAccount as owner} from './profile-fixture'

const member = 'z6MkneQquFpmkPtR3ZVtwqmX23HrBLscVT3861iB8CArivmh'
const path = '/writing'
const id = `hm://${owner}${path}`
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const account = (uid: string, name: string) => ({type: 'account', id: {uid}, metadata: {name}})
const accounts = {[owner]: account(owner, 'Fixture Publisher'), [member]: account(member, 'Ana')}
const rpc = (value: unknown) => Response.json({json: value})
let mode = '', writes = 0, granted = false
let enabled = false
let held: Promise<void> | undefined, release: (() => void) | undefined

export async function handlePeopleFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname === '/people-fixture/start') {
    release?.()
    release = undefined
    mode = (await req.json()).mode || ''
    held = mode === 'held' ? new Promise<void>(resolve => { release = resolve }) : undefined
    writes = 0
    granted = false
    enabled = true
    return rpc({})
  }
  if (req.method === 'POST' && url.pathname === '/people-fixture/release') {
    release?.()
    return rpc({})
  }
  if (req.method === 'POST' && url.pathname === '/people-fixture/end') {
    const expected = (await req.json()).writes
    enabled = false
    release?.()
    return Response.json({writes}, {status: expected === writes ? 200 : 409})
  }
  if (!enabled || url.hostname !== 'localhost') return null
  const param = (k: string) => url.searchParams.get(k)
  if (url.pathname === '/api/Resource' && param('id') === id) return rpc({type: 'document', document: {
    account: owner, path, version, authors: [owner], metadata: {name: 'Writing together'}, content: [],
  }})
  if (url.pathname === '/api/Query') {
    const [include] = JSON.parse(param('includes') ?? '[]')
    if (include?.space === owner && include.path === path) return rpc({results: []})
  }
  if (url.pathname === '/api/Account' && param('id') === member) return rpc(accounts[member])
  if (url.pathname === '/api/ListDocumentCollaborators' && param('targetId') === `hm://${owner}`) {
    const members = mode === 'alone' ? [] : [{account: {uid: member}, role: 'member'}]
    return rpc({publisherUid: owner, accounts, grantedCapabilities: [], parentCapabilities: [], grantedMembers: [], members})
  }
  if (url.pathname === '/api/ListDocumentCollaborators' && param('targetId') === id) {
    if (mode === 'list-error') { mode = 'alone'; return new Response(null, {status: 503}) }
    return rpc({publisherUid: owner, accounts: {[owner]: accounts[owner]}, grantedCapabilities: [], parentCapabilities: [], grantedMembers: [], members: []})
  }
  if (url.pathname === '/api/ListCapabilities' && param('targetId') === id) return rpc({capabilities: granted ? [{account: owner, delegate: member, role: 'WRITER', path}] : []})
  if (url.pathname === '/api/MentionCandidates' && param('siteUid') === owner) {
    if (mode === 'search-error') { mode = ''; return new Response(null, {status: 503}) }
    return rpc([{type: 'account', id: {uid: member}, title: 'Ana'}])
  }
  if (req.method === 'POST' && url.pathname === '/api/PublishBlobs') {
    writes++
    try {
      const {blobs} = decode<{blobs: {data: Uint8Array}[]}>(new Uint8Array(await req.arrayBuffer()))
      const data = blobs[0]!.data
      const cap = decode<{type: string; role: string; path: string; signer: Uint8Array; delegate: Uint8Array}>(data)
      if (blobs.length !== 1 || !verifyBlob(data) || cap.type !== 'Capability' || cap.role !== 'WRITER' ||
        cap.path !== path || base58btc.encode(cap.signer) !== owner || base58btc.encode(cap.delegate) !== member)
        return new Response(null, {status: 422})
      if (mode === 'reject') return new Response(null, {status: 403})
      if (mode === 'uncertain') { mode = ''; return new Response(null, {status: 503}) }
      if (held) await held
      granted = true // In-memory projection, discarded at reset; never insert the capability into a daemon.
      return rpc({})
    } catch { return new Response(null, {status: 422}) }
  }
  return null
}
