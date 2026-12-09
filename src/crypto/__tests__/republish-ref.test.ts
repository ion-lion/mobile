import {expect, test} from 'bun:test'
import {decode} from '@ipld/dag-cbor'
import {base58btc} from 'multiformats/bases/base58'
import {accountIdFromSeed, createHomeGenesisChange, createRepublishRef, signerFromKeyPair, verifyBlob} from '../index'

const destinationSeed = new Uint8Array(32).fill(42)
const sourceSeed = new Uint8Array(32).fill(43)
const signer = signerFromKeyPair(destinationSeed)
const space = accountIdFromSeed(destinationSeed)
const source = accountIdFromSeed(sourceSeed)
const timestampMs = 1_797_000_000_000

async function input(targetSpace = source) {
  const {cid} = await createHomeGenesisChange(signerFromKeyPair(targetSpace === space ? destinationSeed : sourceSeed))
  return {space, path: '/docs/mirror', genesis: cid.toString(), timestampMs, generation: timestampMs, targetSpace, targetPath: '/guide'}
}

test('republish signs only a live destination ref, directed at the original account and path', async () => {
  const request = await input()
  const {blobs} = await createRepublishRef({...request, capability: request.genesis}, signer)
  expect(blobs).toHaveLength(1)
  const data = blobs[0]!.data
  expect(verifyBlob(data)).toBe(true)
  expect(decode(data)).toMatchObject({
    type: 'Ref',
    path: request.path,
    signer: base58btc.decode(space),
    generation: timestampMs,
    heads: [],
    redirect: {path: '/guide', republish: true, space: base58btc.decode(source)},
  })
  const ref = decode<Record<string, unknown>>(data)
  expect(String(ref.genesisBlob)).toBe(request.genesis)
  expect(String(ref.capability)).toBe(request.genesis)
  expect(ref).not.toHaveProperty('space')
  expect(ref.redirect).not.toHaveProperty('version')
})

test('same-space republish omits target space and rejects home and self redirects', async () => {
  const request = await input(space)
  const {blobs} = await createRepublishRef(request, signer)
  expect(decode<Record<string, unknown>>(blobs[0]!.data).redirect).toEqual({path: '/guide', republish: true})
  await expect(createRepublishRef({...request, path: request.targetPath}, signer)).rejects.toThrow('different destination')
  await expect(createRepublishRef({...request, path: '/'}, signer)).rejects.toThrow('document path')
  await expect(createRepublishRef({...request, targetPath: ''}, signer)).rejects.toThrow('document path')
})
