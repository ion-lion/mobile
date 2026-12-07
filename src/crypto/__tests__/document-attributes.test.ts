import {expect, test} from 'bun:test'
import {createChange, createChangeOps, keyPairFromMnemonic, signerFromKeyPair, verifyBlob} from '../index'
import {decode} from '../cbor'
import {signDocumentAttributes} from '../document-attributes'

const pair = keyPairFromMnemonic('legal winner thank year wave sausage worth useful legal winner thank yellow')
const signer = signerFromKeyPair(pair)
const timestampMs = 1700000000000

async function history() {
  const genesis = await createChange(createChangeOps({
    timestampMs,
    ops: [{type: 'ReplaceBlock', block: {id: 'body', type: 'Paragraph', text: 'Keep this body'}}],
  }).unsignedBytes, signer)
  const heads = await Promise.all(['first', 'second'].map((key) => createChange(createChangeOps({
    timestampMs: timestampMs + 1,
    genesisCid: genesis.cid,
    deps: [genesis.cid],
    depth: 1,
    ops: [{type: 'SetAttributes', attrs: [{key: ['extra', key], value: key}]}],
  }).unsignedBytes, signer)))
  const base = {genesis: genesis.cid.toString(), version: heads.map(({cid}) => cid.toString()).join('.'), depth: 1, generation: 7}
  return {base, heads}
}

test('signs only touched paths on all current heads, retaining document identity and visibility', async () => {
  const {base, heads} = await history()
  const edits = [
    {key: ['extra', 'first'], value: 0},
    {key: ['flag'], value: false},
    {key: ['cover'], value: null},
  ]
  const {version, blobs} = await signDocumentAttributes({
    account: pair.accountId, path: '/same-document', base, edits, timestampMs: timestampMs + 2, visibility: 'Private',
  }, signer)
  expect(blobs).toHaveLength(2)
  expect(blobs.every(({data}) => verifyBlob(data))).toBe(true)
  expect(blobs[0]!.cid).toBe(version)
  const change = decode(blobs[0]!.data) as any
  expect(change.signer).toEqual((decode(blobs[1]!.data) as any).signer)
  expect(String(change.genesis)).toBe(base.genesis)
  expect(change.depth).toBe(2)
  expect(change.deps.map(String)).toEqual(heads.map(({cid}) => String(cid)))
  expect(change.body).toEqual({opCount: 3, ops: edits.map((edit) => ({type: 'SetAttributes', attrs: [edit]}))})
  const ref = decode(blobs[1]!.data) as any
  expect(ref.path).toBe('/same-document')
  expect(ref.generation).toBe(7)
  expect(ref.visibility).toBe('Private')
  expect(String(ref.genesisBlob)).toBe(base.genesis)
  expect(ref.heads.map(String)).toEqual([version])
})

test('rejects empty updates and unsupported number values before signing', async () => {
  const {base} = await history()
  const input = {account: pair.accountId, path: '/same-document', base, timestampMs: timestampMs + 2}
  await expect(signDocumentAttributes({...input, edits: []}, signer)).rejects.toThrow('no attribute changes')
  await expect(signDocumentAttributes({...input, edits: [{key: ['count'], value: 1.5}]}, signer)).rejects.toThrow('whole number')
})
