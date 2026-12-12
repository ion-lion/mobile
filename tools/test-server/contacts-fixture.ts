import {decode} from '../../src/crypto/cbor'
import {profileAccount} from './profile-fixture'

// The BIP39 test vector is the owner. These two accounts belong to this fixture alone (ed25519 keys of
// sha256("contacts-fixture-ada") and sha256("contacts-fixture-robin")), so naming them never renames an account
// another fixture serves, such as the bookmark fixture's unnamed z6MkfzKM… account.
const ada = 'z6MkneQquFpmkPtR3ZVtwqmX23HrBLscVT3861iB8CArivmh'
const robin = 'z6MkqEAgrWABJPZWVem8fqr2cEs2cVNEVaExVSaW7oUBywLa'
const profileSubject = 'z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK'
const profileSpace = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const accounts = [
  {id: ada, profile: {name: 'Ada Fixture'}},
  {id: robin, profile: {name: 'Robin Fixture'}},
]
const rpc = (json: unknown) => Response.json({json})
let failNextList = false
let failNextFollowers = false
let fullNextPage = false

/** Mount before the generic localhost read fixture in the combined test server. */
export async function handleContactsFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname === '/contacts-fixture/fail-list-once') {
    failNextList = true
    return Response.json({ok: true})
  }
  if (req.method === 'POST' && url.pathname === '/contacts-fixture/fail-followers-once') {
    failNextFollowers = true
    return Response.json({ok: true})
  }
  // The next owner read returns a full page of 100 records (the API's only page): older contacts may be missing.
  if (req.method === 'POST' && url.pathname === '/contacts-fixture/full-page-once') {
    fullNextPage = true
    return Response.json({ok: true})
  }
  if (url.hostname !== 'localhost') return null
  // Replay hyper.media's Resource answer for this public contact. A 200 is not a document.
  const owner = 'z6MkgisVMELvqnsCo3dYmtVpy8PiqPGMVwfAyBWFn84vebq4'
  const tsid = 'z6BsNm8RN5wYU7'
  const id = `hm://${owner}/${tsid}`
  if (req.method === 'GET' && url.pathname === '/api/Resource' && url.searchParams.get('id') === id) {
    return rpc({type: 'error', id: {id, uid: owner, path: [tsid], latest: true}, message: 'Unable to get resource with kind: contact'})
  }
  if (req.method === 'GET' && url.pathname === '/api/SubjectContacts') {
    if (url.searchParams.get('__value') !== profileSubject) return rpc([])
    if (failNextFollowers) {
      failNextFollowers = false
      return new Response('Injected followers failure', {status: 503})
    }
    return rpc([{account: robin, subject: profileSubject}])
  }
  if (req.method === 'GET' && url.pathname === '/api/AccountContacts') {
    if (url.searchParams.get('__value') === profileSubject) return rpc([
      {account: profileSubject, subject: ada, name: 'Owner label, not viewer label', subscribe: {profile: true}},
      {account: profileSubject, subject: ada, subscribe: {profile: true}},
      {account: profileSubject, subject: profileSpace, subscribe: {site: true}},
    ])
    if (url.searchParams.get('__value') !== profileAccount) return rpc([])
    const newest = {account: profileAccount, subject: ada, name: 'Workshop friend', subscribe: {profile: true}}
    if (!fullNextPage) return rpc([newest])
    fullNextPage = false
    // Older records about the same subject keep the row count at one while the page is full.
    return rpc([newest, ...Array.from({length: 99}, (_, i) => ({...newest, name: `Earlier name ${i}`}))])
  }
  if (req.method === 'POST' && url.pathname === '/api/ListAccounts') {
    if (failNextList) {
      failNextList = false
      return new Response('Injected directory failure', {status: 503})
    }
    const body = decode<{pageSize?: number}>(new Uint8Array(await req.arrayBuffer()))
    if (body?.pageSize !== 100) return new Response('Expected a ListAccounts CBOR request', {status: 400})
    return Response.json({accounts})
  }
  if (req.method === 'GET' && url.pathname === '/api/Account') {
    if (url.searchParams.get('id') === profileSubject) return rpc({type: 'account', metadata: {name: 'List Fixture'}})
    const account = accounts.find(({id}) => id === url.searchParams.get('id'))
    if (account) return rpc({type: 'account', metadata: account.profile})
  }
  if (req.method === 'GET' && url.pathname === '/api/Query') {
    const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
    if (include?.path === '' && (include.space === profileSubject || accounts.some(({id}) => id === include.space))) return rpc({results: []})
  }
  return null
}
