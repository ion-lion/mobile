import {afterEach, expect, spyOn, test} from 'bun:test'
import {decode} from '@ipld/dag-cbor'
import {commitSpaceAttempt, newSpaceDraft, prepareSpaceAttempt} from '../create-space'
import {createSpaceRootIfAbsent, readSpaceRoot} from '../space-network'
import {principalToString, signerFromKeyPair} from '../../crypto/index'

const signer = signerFromKeyPair(new Uint8Array(32).fill(17))
const target = {account: principalToString(signer.principal), server: 'https://seed.test'}
const attemptForTest = () => prepareSpaceAttempt(target, {...newSpaceDraft, name: 'A first home'}, {}, 1700000000000, signer)
const response = (json: unknown) => Response.json({json})
let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

test('reads the exact account root and never follows a Seed redirect', async () => {
  fetchSpy = spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response({type: 'not-found'}))
    .mockResolvedValueOnce(response({type: 'redirect', redirectTarget: 'hm://somewhere'}))
    .mockResolvedValueOnce(response({type: 'document', document: {account: target.account, path: '', version: 'ours'}}))
    .mockResolvedValueOnce(response({type: 'document', document: {account: target.account, path: '/other', version: 'x'}}))
    .mockResolvedValueOnce(new Response(null, {status: 404}))
  await expect(readSpaceRoot(target)).resolves.toEqual({kind: 'absent'})
  await expect(readSpaceRoot(target)).resolves.toEqual({kind: 'redirect'})
  await expect(readSpaceRoot(target)).resolves.toEqual({kind: 'document', version: 'ours'})
  await expect(readSpaceRoot(target)).rejects.toThrow('verifiable space root')
  await expect(readSpaceRoot(target)).rejects.toThrow('404')
  expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual(
    Array(5).fill(`https://seed.test/api/Resource?id=hm%3A%2F%2F${target.account}`),
  )
})

test('sends the complete signed attempt to the conditional action and confirms the returned version', async () => {
  const attempt = await attemptForTest()
  fetchSpy = spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response({kind: 'created', version: attempt.version}))
    .mockResolvedValueOnce(response({kind: 'exists'}))
    .mockResolvedValueOnce(response({kind: 'created', version: 'other'}))
  await expect(createSpaceRootIfAbsent(attempt)).resolves.toBe('created')
  await expect(createSpaceRootIfAbsent(attempt)).resolves.toBe('exists')
  await expect(createSpaceRootIfAbsent(attempt)).rejects.toThrow('signed version')
  for (const [url, init] of fetchSpy.mock.calls) {
    expect(url).toBe('https://seed.test/api/CreateRootIfAbsent')
    expect(init).toMatchObject({method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/cbor'}})
    expect(decode(init?.body as Uint8Array)).toEqual({space: target.account, blobs: attempt.blobs})
  }
})

test('an older server never falls back to PublishBlobs; the signed attempt stays unconfirmed', async () => {
  const attempt = await attemptForTest()
  fetchSpy = spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response({type: 'not-found'}))
    .mockResolvedValueOnce(new Response(null, {status: 404}))
    .mockResolvedValueOnce(response({type: 'not-found'}))
  const result = await commitSpaceAttempt(attempt, {
    currentTarget: () => target,
    readRoot: readSpaceRoot,
    createIfAbsent: createSpaceRootIfAbsent,
  })
  expect(result).toEqual({kind: 'unconfirmed', reason: 'This server does not support creating a space from mobile yet.'})
  expect(fetchSpy.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/api/Resource', '/api/CreateRootIfAbsent', '/api/Resource',
  ])
})
