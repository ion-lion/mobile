import {expect, test} from 'bun:test'
import {cidFromBytes, verifyBlob} from '../../crypto/blob'
import {decode} from '../../crypto/cbor'
import {keyPairFromPrivateKey, principalFromEd25519, sign} from '../../crypto/primitives'
import {ChildAddressTaken, prepareNewDocument, type NewDocumentInput} from '../publish-new-document'

const pair = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
const signer = {principal: principalFromEd25519(pair.publicKey), sign: async (bytes: Uint8Array) => sign(pair.privateKey, bytes)}
const writerSpace = keyPairFromPrivateKey(new Uint8Array(32).fill(8))
const parent = {account: pair.accountId, path: ['notes']}
const input: NewDocumentInput = {server: 'https://seed.example/', signerAccount: pair.accountId, parent,
  kind: 'document', title: ' Trip Plan ', manualSegment: null, timestampMs: 1800000000000}
const cid = cidFromBytes(new Uint8Array([1])).toString()
const endpoint = 'https://seed.example/api/PublishNewDocument'

type BlobPair = {blobs: {cid: string; data: Uint8Array}[]}
for (const kind of ['collection', 'document'] as const) {
  test(`${kind} submits its signed genesis and only its public Ref`, async () => {
    const collection = kind === 'collection'
    const space = collection ? writerSpace.accountId : pair.accountId
    const ready = await prepareNewDocument({...input, kind, parent: {...parent, account: space}, summary: 'Going away',
      icon: `ipfs://${cid}`, cover: `ipfs://${cid}`, capability: collection ? cid : undefined}, signer)
    expect(ready.address).toBe(`hm://${space}/notes/trip-plan`)
    let calls = 0
    await ready.submit(async (url, init) => {
      calls++
      expect(url).toBe(endpoint)
      expect(init.method).toBe('POST')
      expect(init.headers).toMatchObject({'Content-Type': 'application/cbor'})
      const {blobs} = decode<BlobPair>(init.body as Uint8Array)
      expect(blobs.length).toBe(2)
      for (const blob of blobs) {
        expect(verifyBlob(blob.data)).toBe(true)
        expect(blob.cid).toBe(cidFromBytes(blob.data).toString())
      }
      expect(blobs[0]!.cid).toBe(ready.version)
      const change = decode<any>(blobs[0]!.data)
      expect(change.type).toBe('Change')
      for (const field of ['genesis', 'deps', 'depth']) expect(change[field]).toBeUndefined()
      const metadata = Object.entries({name: 'Trip Plan', summary: 'Going away', icon: `ipfs://${cid}`, cover: `ipfs://${cid}`})
        .map(([k, value]) => ({type: 'SetAttributes', attrs: [{key: [k], value}]}))
      const extra = collection ? [
        {type: 'ReplaceBlock', block: {id: 'children', type: 'Query', style: 'Table', columnCount: 3, banner: false,
          query: {includes: [{space, path: 'notes/trip-plan', mode: 'Children'}], sort: [{term: 'updated', reverse: true}]}}},
        {type: 'MoveBlocks', blocks: ['children'], parent: ''},
      ] : []
      expect(change.body).toEqual({opCount: metadata.length + extra.length, ops: [...metadata, ...extra]})
      const ref = decode<any>(blobs[1]!.data)
      expect(ref).toMatchObject({type: 'Ref', signer: signer.principal, generation: input.timestampMs, path: '/notes/trip-plan'})
      expect(ref.capability?.toString()).toBe(collection ? cid : undefined)
      expect(ref.space).toEqual(collection ? principalFromEd25519(writerSpace.publicKey) : undefined)
      expect(ref.genesisBlob.toString()).toBe(ready.version)
      expect(ref.heads.map(String)).toEqual([ready.version])
      expect(ref.visibility).toBeUndefined()
      expect(ref.redirect).toBeUndefined()
      return Response.json({json: {cids: blobs.map(b => b.cid)}})
    })
    expect(calls).toBe(1)
  })
}

test('retries reuse the exact request after lost and mismatched acknowledgements', async () => {
  let signatures = 0
  const ready = await prepareNewDocument(input, {...signer, async sign(bytes) { signatures++; return signer.sign(bytes) }})
  let original: Uint8Array
  await expect(ready.submit(async (_, init) => {
    const bytes = init.body as Uint8Array
    original = bytes.slice()
    bytes.fill(0)
    throw new Error('connection reset')
  })).rejects.toThrow('connection reset')
  await expect(ready.submit(async () => Response.json({json: {cids: [ready.version, ready.version]}}))).rejects.toThrow('did not confirm')
  await ready.submit(async (url, init) => {
    expect(url).toBe(endpoint)
    expect(init.body).toEqual(original!)
    return Response.json({json: {cids: decode<BlobPair>(original!).blobs.map(b => b.cid)}})
  })
  expect(signatures).toBe(2)
})

test('occupied and unsupported servers are errors, never a generic publish fallback', async () => {
  const ready = await prepareNewDocument(input, signer)
  for (const status of [409, 404, 501, 500]) {
    const urls: string[] = []
    const result = ready.submit(async url => { urls.push(url); return Response.json({error: 'refused'}, {status}) })
    if (status === 409) await expect(result).rejects.toBeInstanceOf(ChildAddressTaken)
    else await expect(result).rejects.toThrow(`HTTP ${status}`)
    expect(urls).toEqual([endpoint])
  }
})

test('invalid form, identity, capability and unuploaded media fail before signing', async () => {
  let signatures = 0
  for (const bad of [{title: ' '}, {manualSegment: 'a/b'}, {manualSegment: 'api', parent: {...parent, path: []}},
    {parent: {...parent, path: ['..']}}, {signerAccount: 'wrong', capability: cid},
    {parent: {...parent, account: keyPairFromPrivateKey(new Uint8Array(32)).accountId}},
    {capability: 'not-a-cid'}, {server: 'https://seed.example/?invalid'}, {cover: 'app:/local'}, {icon: 'ipfs://bad'}]) {
    await expect(prepareNewDocument({...input, ...bad}, {...signer, async sign(bytes) { signatures++; return signer.sign(bytes) }})).rejects.toThrow()
  }
  expect(signatures).toBe(0)
})
