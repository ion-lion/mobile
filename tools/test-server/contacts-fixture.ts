import {decode} from '../../src/crypto/cbor'
import {profileAccount} from './profile-fixture'

// The BIP39 test vector is the owner; these public IDs are deterministic profile rows.
const ada = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const robin = 'z6MkpVa5nMUR5ZaUEyV1SE48KTNbwTuHRd83RwLgMKc4nGU3'
const accounts = [
  {id: ada, profile: {name: 'Ada Fixture'}},
  {id: robin, profile: {name: 'Robin Fixture'}},
]
const rpc = (json: unknown) => Response.json({json})
let failNextList = false

/** Mount before the generic localhost read fixture in the combined test server. */
export async function handleContactsFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname === '/contacts-fixture/fail-list-once') {
    failNextList = true
    return Response.json({ok: true})
  }
  if (url.hostname !== 'localhost') return null
  if (req.method === 'GET' && url.pathname === '/api/AccountContacts') {
    return rpc(url.searchParams.get('__value') === profileAccount
      ? [{account: profileAccount, subject: ada, name: 'Workshop friend', subscribe: {profile: true}}]
      : [])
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
    const account = accounts.find(({id}) => id === url.searchParams.get('id'))
    if (account) return rpc({type: 'account', metadata: account.profile})
  }
  if (req.method === 'GET' && url.pathname === '/api/Query') {
    const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
    if (include?.path === '' && accounts.some(({id}) => id === include.space)) return rpc({results: []})
  }
  return null
}
