import {CONTACT_NAME_PORT} from './ports'
import {decode, encode} from '@ipld/dag-cbor'
import {base58btc} from 'multiformats/bases/base58'
import {sha256, verify} from '../../src/crypto/primitives'
import {cidFromBytes} from '../../src/crypto/blob'
import {keyPairFromMnemonic, signerFromKeyPair} from '../../src/crypto/index'

// Existing reader synthetic subject and public BIP39 vector signers only.
export const contactSubject = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
export const contactPhrases = [
  'legal winner thank year wave sausage worth useful legal winner thank yellow',
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
]
export const contactSigners = contactPhrases.map(p => signerFromKeyPair(keyPairFromMnemonic(p)))
export const contactOwners = await Promise.all(contactSigners.map(async s => base58btc.encode(await s.getPublicKey())))
type Contact = {id: string; account: string; signer: string; subject: string; name: string; subscribe?: {site?: boolean; profile?: boolean}}
const records = new Map<string, Contact>()
let writes = 0
let failNext = false
let lookupUnavailable = false
const api = (json: unknown) => Response.json({json})
const reject = (error: string) => Response.json({error}, {status: 409})

export async function handleContactFixture(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname.startsWith('/contact-fixture/')) {
    if (url.pathname === '/contact-fixture/reset') {
      records.clear(); writes = 0; failNext = false; lookupUnavailable = false
      return Response.json({ok: true})
    }
    if (url.pathname === '/contact-fixture/fail-once') {
      failNext = true
      return Response.json({ok: true})
    }
    if (url.pathname === '/contact-fixture/lookup') {
      lookupUnavailable = (await req.json()).unavailable === true
      return Response.json({ok: true})
    }
    if (url.pathname === '/contact-fixture/follow') {
      const owner = contactOwners[0]!
      records.set(owner, {id: `${owner}/${base58btc.encode(new Uint8Array(10).fill(1))}`, account: owner,
        signer: owner, subject: contactSubject, name: '', subscribe: {profile: true, site: true}})
      return Response.json({ok: true})
    }
    if (url.pathname === '/contact-fixture/assert') {
      const expected = await req.json() as {writes: number; owner?: string; name?: string | null; follows?: boolean}
      const record = records.get(expected.owner ?? contactOwners[0]!)
      const ok = writes === expected.writes && (expected.name === undefined || (record?.name ?? null) === expected.name) &&
        (expected.follows === undefined || (record?.subscribe?.profile === true && record?.subscribe?.site === true) === expected.follows)
      return Response.json({ok, writes, record}, {status: ok ? 200 : 409})
    }
    return new Response(null, {status: 404})
  }
  if (req.method === 'GET' && url.pathname === '/api/Search' && url.port === String(CONTACT_NAME_PORT)) {
    const query = (url.searchParams.get('query') ?? '').toLowerCase()
    const id = {id: `hm://${contactSubject}`, uid: contactSubject, path: []}
    return api({entities: [
      ...('hypermedia'.includes(query) ? [{id, type: 'profile', title: 'Hypermedia'}] : []),
    ]})
  }
  if (req.method === 'GET' && url.pathname === '/api/AccountContacts' && url.port === String(CONTACT_NAME_PORT)) {
    if (lookupUnavailable) return Response.json({error: 'Injected contact lookup failure'}, {status: 503})
    const owner = url.searchParams.get('__value')
    if (!owner || !contactOwners.includes(owner)) return reject('Expected fixture owner in __value')
    return api(records.has(owner) ? [records.get(owner)] : [])
  }
  if (req.method !== 'POST' || url.pathname !== '/api/PublishBlobs' || url.port !== String(CONTACT_NAME_PORT)) return null
  let envelope: any
  try { envelope = decode(new Uint8Array(await req.clone().arrayBuffer())) } catch { return reject('Expected strict DAG-CBOR') }
  try {
    if (!Array.isArray(envelope.blobs) || !envelope.blobs.length) return reject('Missing blobs')
    const blob: any = decode(envelope.blobs[0].data)
    // The pre-existing reader reply fixture owns non-Contact blobs.
    if (blob.type !== 'Contact') return null
    if (envelope.blobs.length !== 1) return reject('Expected one Contact')
    const owner = base58btc.encode(blob.signer)
    if (!contactOwners.includes(owner) || (blob.account && base58btc.encode(blob.account) !== owner)) return reject('Unexpected authority')
    if (!verify(blob.signer.subarray(2), encode({...blob, sig: new Uint8Array(64)}), blob.sig)) return reject('Invalid signature')
    if (!Number.isSafeInteger(Number(blob.ts)) || Number(blob.ts) <= 0) return reject('Invalid timestamp')
    const previous = records.get(owner)
    if (blob.id !== undefined && (!previous || blob.id !== previous.id.split('/')[1])) return reject('Unknown contact id')
    if (blob.id === undefined && previous) return reject('Rename must reuse the contact id')
    if (blob.subject !== undefined && base58btc.encode(blob.subject) !== contactSubject) return reject('Unexpected subject')
    if (blob.name !== undefined && (typeof blob.name !== 'string' || !blob.name || blob.name.trim() !== blob.name)) return reject('Expected trimmed nonempty name')
    if (blob.subject === undefined && (blob.name !== undefined || !previous || blob.subscribe !== undefined)) return reject('Invalid tombstone')
    if (previous?.subscribe && (blob.subscribe?.site !== previous.subscribe.site || blob.subscribe?.profile !== previous.subscribe.profile))
      return reject('Must preserve following')
    if (failNext) { failNext = false; return Response.json({error: 'Injected contact publish failure'}, {status: 503}) }
    if (blob.subject === undefined) records.delete(owner)
    else {
      const bytes = new Uint8Array(10)
      const stamp = new Uint8Array(8)
      new DataView(stamp.buffer).setBigUint64(0, BigInt(blob.ts))
      bytes.set(stamp.subarray(2)); bytes.set(sha256(envelope.blobs[0].data).subarray(0, 4), 6)
      records.set(owner, {id: previous?.id ?? `${owner}/${base58btc.encode(bytes)}`, account: owner, signer: owner,
        subject: contactSubject, name: blob.name ?? '', ...(blob.subscribe ? {subscribe: blob.subscribe} : {})})
    }
    writes++
    return api({cids: [cidFromBytes(envelope.blobs[0].data).toString()]})
  } catch { return reject('Invalid Contact envelope') }
}
