import {expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {accountIdFromSeed, createHomeGenesisChange, createTombstoneRef, principalFromString, signerFromKeyPair, verifyBlob} from '../index'
import {decode} from '../vendor/codecs.js'

const signer = signerFromKeyPair(new Uint8Array(32).fill(42))
const space = accountIdFromSeed(new Uint8Array(32).fill(43))
const timestampMs = 1760000000000

async function fixture() {
  const genesis = (await createHomeGenesisChange(signer)).cid.toString()
  return {space, path: '/parent/child', genesis, generation: 7, capability: genesis, timestampMs}
}

test('signed deletion has empty heads and no redirect, preserving the target and delegated signer', async () => {
  const input = await fixture()
  const {blobs} = await createTombstoneRef(input, signer)
  expect(blobs).toHaveLength(1)
  expect(verifyBlob(blobs[0]!.data)).toBe(true)
  expect(decode(blobs[0]!.data)).toMatchObject({
    type: 'Ref',
    space: principalFromString(space),
    signer: principalFromString(accountIdFromSeed(new Uint8Array(32).fill(42))),
    path: input.path,
    genesisBlob: CID.parse(input.genesis),
    capability: CID.parse(input.capability),
    generation: 7,
    heads: [],
  })
  expect(decode(blobs[0]!.data)).not.toHaveProperty('redirect')
})

test('does not sign a space-home deletion', async () => {
  const input = await fixture()
  for (const path of ['', '/']) await expect(createTombstoneRef({...input, path}, signer)).rejects.toThrow('space home')
})
