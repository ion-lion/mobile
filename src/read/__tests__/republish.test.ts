import {expect, test} from 'bun:test'
import {decode} from '@ipld/dag-cbor'
import {base58btc} from 'multiformats/bases/base58'
import {accountIdFromSeed, createHomeGenesisChange, signerFromKeyPair, verifyBlob} from '../../crypto'
import {keyPairFromPrivateKey} from '../../crypto/primitives'
import {saveKey} from '../../identity'
import {documentAddress, republishDestination, republishDocument, verifyRepublish, writerCapability} from '../republish'

const seed = new Uint8Array(32).fill(54)
const writer = accountIdFromSeed(seed)
const source = {uid: accountIdFromSeed(new Uint8Array(32).fill(55)), path: ['guide']}
const parent = {uid: writer, path: ['docs']}
const destination = {uid: writer, path: ['docs', 'guide']}
const server = 'https://fixtures.example'
const nowMs = 1_797_000_000_000
const input = {server, account: writer, source, parent, segment: 'guide', nowMs}

async function fixture() {
  let raw = ''
  const store = {get: () => raw, set: (_: string, value: string) => { raw = value }, forget: () => { raw = '' }}
  saveKey(store, keyPairFromPrivateKey(seed), 'Writer', nowMs)
  const {cid} = await createHomeGenesisChange(signerFromKeyPair(seed))
  let current: any = {type: 'not-found', id: destination}
  let visibility: string | number = 1
  const requests: string[] = []
  const request = async (origin: string, key: string, params: Record<string, unknown>) => {
    expect(origin).toBe(server)
    expect(key).toBe('Resource')
    requests.push(String(params.id))
    if (params.id === documentAddress(destination)) return current
    for (const id of [parent, source]) {
      if (params.id === documentAddress(id)) return {
        type: 'document', id,
        document: {account: id.uid, path: `/${id.path.join('/')}`, generationInfo: {genesis: String(cid)}, visibility},
      }
    }
    throw new Error('Unexpected address')
  }
  return {store, request, requests, cid, setCurrent: (c: unknown) => {current = c}, setVisibility: (v: typeof visibility) => {visibility = v}}
}
const mirror = {type: 'redirect', id: destination, redirectTarget: {id: documentAddress(source)}, republish: true}

test('publishes a signed CBOR redirect and opens only the checked, unpinned mirror', async () => {
  const f = await fixture()
  const post: typeof fetch = async (url, options) => {
    expect(url).toBe(`${server}/api/PublishBlobs`)
    expect(options?.method).toBe('POST')
    expect(options?.redirect).toBe('error')
    const {blobs} = decode<{blobs: [{data: Uint8Array}]}>(options!.body as Uint8Array)
    expect(blobs).toHaveLength(1)
    expect(verifyBlob(blobs[0].data)).toBe(true)
    const ref = decode<Record<string, unknown>>(blobs[0].data)
    expect(ref).toMatchObject({path: '/docs/guide', heads: [], signer: base58btc.decode(writer),
      redirect: {space: base58btc.decode(source.uid), path: '/guide', republish: true}})
    expect(String(ref.genesisBlob)).toBe(String(f.cid))
    f.setCurrent(mirror)
    return Response.json({})
  }
  expect(await republishDocument(input, f.store, f.request, post)).toEqual({status: 'published', url: documentAddress(destination), error: ''})
  expect(f.requests.filter(id => id === documentAddress(source))).toHaveLength(2)
})

test('does not write at an occupied or unverified address or republish a private document', async () => {
  const f = await fixture()
  let posted = 0
  const post: typeof fetch = async () => { posted++; return Response.json({}) }
  for (const occupied of [mirror, {type: 'tombstone', id: destination}, {type: 'not-found', id: parent}]) {
    f.setCurrent(occupied)
    expect(await republishDocument(input, f.store, f.request, post)).toMatchObject({status: 'failed', url: ''})
  }
  f.setVisibility('PRIVATE')
  expect(await republishDocument(input, f.store, f.request, post)).toMatchObject({status: 'failed', error: 'Only a public document can be republished.'})
  expect(posted).toBe(0)
})

test('verifies a lost response without retransmitting; check again never posts', async () => {
  const f = await fixture()
  let posted = 0
  const post: typeof fetch = async () => { posted++; throw new Error('connection closed') }
  expect(await republishDocument(input, f.store, f.request, post)).toMatchObject({status: 'unconfirmed', url: ''})
  f.setCurrent({...mirror, redirectTarget: {id: `${documentAddress(source)}?v=other`}})
  expect(await verifyRepublish(server, destination, source, f.request)).toMatchObject({status: 'unconfirmed'})
  f.setCurrent(mirror)
  expect(await verifyRepublish(server, destination, source, f.request)).toMatchObject({status: 'published'})
  expect(posted).toBe(1)
})

test('checks delegated capability scope against the final path, not just its parent', async () => {
  const scopedParent = {uid: source.uid, path: ['scope']}
  const dest = republishDestination(scopedParent, 'café')
  const read = async (_: string, key: string, params: Record<string, unknown>) => {
    expect(key).toBe('ListCapabilities')
    expect(params.targetId).toBe(`hm://${source.uid}/scope/caf%C3%A9`)
    return {capabilities: [
      {id: 'exact-parent', account: source.uid, path: '/scope', noRecursive: true, delegate: writer, role: 'WRITER'},
      {id: 'exact-wire-parent', account: source.uid, path: '/scope', isExact: true, delegate: writer, role: 'WRITER'},
      {id: 'different-writer', account: source.uid, path: '/scope', delegate: source.uid, role: 'WRITER'},
      {id: 'matching', account: source.uid, path: '/scope', delegate: writer, role: 'WRITER'},
    ]}
  }
  expect(await writerCapability(server, writer, dest, read)).toBe('matching')
  expect(() => republishDestination(scopedParent, '../escape')).toThrow('valid final URL segment')
})

test('prepares a private sibling draft from the exact revision without a publish', async () => {
  const {loadDuplicateDraft} = await import('../duplicate-draft')
  const f = await fixture()
  const id = {uid: writer, path: ['docs', 'source']}
  const version = String(f.cid)
  const content = [{block: {id: 'a', type: 'Paragraph', text: 'Body', attributes: {mark: 'x'}}, children: []}]
  const metadata = {name: 'Original', summary: 'Summary', icon: 'ipfs://picture', properties: {ok: true}}
  const doc = {account: writer, path: '/docs/source', version, visibility: 2, content, metadata}
  const read = async (_: string, key: string, params: Record<string, unknown>) => {
    expect(key).toBe('Resource')
    expect(params.id).toBe(`${documentAddress(id)}?v=${version}`)
    return {type: 'document', id, document: doc}
  }
  expect(await loadDuplicateDraft(server, writer, id, version, read)).toEqual({
    signer: writer, server, kind: 'document', parent: {account: writer, path: ['docs']}, title: 'Original Copy',
    metadata: {...metadata, name: 'Original Copy'}, content, visibility: 'PRIVATE',
  })
  expect(doc.metadata.name).toBe('Original')
  await expect(loadDuplicateDraft(server, writer, id, version, async () => ({type: 'redirect', id}))).rejects.toThrow('exact document')
})
