import {afterEach, beforeEach, expect, test} from 'bun:test'
import {encode} from '../../src/crypto/cbor'
import {createProfilePublishBlobs, keyPairFromMnemonic, signerFromKeyPair} from '../../src/crypto/index'
import {previousProfile, type PreviousProfile} from '../../src/profile/load'
import {apiUrl} from '../../src/read/client'
import {handle} from './routes'
import {identityFixtureBlock, profileAccount, seedSpaceIdentityFixture} from './profile-fixture'

// Exercise the Contract's combined route in process; a missing read route must fail, not proxy.
const origin = 'http://127.0.0.1:4790'
const home = `hm://${profileAccount}`
const signer = signerFromKeyPair(keyPairFromMnemonic('legal winner thank year wave sausage worth useful legal winner thank yellow'))
const originalFetch = globalThis.fetch
const control = (action: string) => handle(new Request(`${origin}/profile-fixture/${action}`, {method: 'POST'}))

beforeEach(async () => {
  globalThis.fetch = (async () => { throw new Error('unexpected upstream fetch') }) as typeof fetch
  expect((await control('reset')).status).toBe(200)
})
afterEach(() => { globalThis.fetch = originalFetch })

async function read(key: string, params: Record<string, string>) {
  const url = new URL(apiUrl(origin, key, params))
  const response = await handle(new Request(url))
  expect(response.status).toBe(200)
  return (await response.json()).json
}
async function write(name: string, previous?: PreviousProfile, metadata: Record<string, string> = {name, summary: `${name} summary`}) {
  const input = await createProfilePublishBlobs({account: profileAccount, metadata, timestampMs: 1700000000000, previous}, signer)
  const response = await handle(new Request(`${origin}/api/PublishBlobs`, {method: 'POST', body: encode({blobs: input.blobs})}))
  return {status: response.status, version: input.changeCid.toString(), genesis: input.genesis.toString(), metadata}
}

test('Contract fixture reads the published home and extends its actual head', async () => {
  expect((await read('Resource', {id: home})).type).toBe('not-found')
  const first = await write('First')
  expect(first.status).toBe(200)
  const resource = await read('Resource', {id: home})
  expect(resource).toMatchObject({type: 'document', document: {
    account: profileAccount, path: '', genesis: first.genesis, version: first.version, metadata: first.metadata,
  }})
  const previous = previousProfile(resource.document, await read('ListChanges', {targetId: home}))
  expect(previous).toEqual({genesis: first.genesis, version: first.version, generation: 1, depth: 1})
  // Correct depth and genesis alone are insufficient: this change skips the first publish.
  expect((await write('Wrong parent', {...previous, version: first.genesis})).status).toBe(409)
  expect((await write('Wrong depth', {...previous, depth: 0})).status).toBe(409)
  expect((await write('Other generation', {...previous, generation: 2})).status).toBe(409)
  const next = await write('Second', previous)
  expect(next.status).toBe(200)
  expect((await write('Stale', previous)).status).toBe(409)
  expect((await control('assert-updated')).status).toBe(200)
  const document = (await read('Resource', {id: home})).document
  expect(document.metadata).toEqual(next.metadata)
  expect(previousProfile(document, await read('ListChanges', {targetId: home}))).toEqual({...previous, version: next.version, depth: 2})
  expect(await read('Account', {id: profileAccount})).toMatchObject({id: {version: next.version}, metadata: next.metadata})
})

test('Contract fixture refuses to create a second home and retains the first publish', async () => {
  const first = await write('First')
  expect(first.status).toBe(200)
  expect((await write('Replacement')).status).toBe(409)
  expect((await control('assert-updated')).status).toBe(409)
  expect(await read('Account', {id: profileAccount})).toMatchObject({id: {version: first.version}, metadata: first.metadata})
})


test('a partial identity update preserves unrelated metadata and the pinned revision', async () => {
  const first = await write('First')
  expect(first.status).toBe(200)
  const initial = (await read('Resource', {id: home})).document
  const previous = previousProfile(initial, await read('ListChanges', {targetId: home}))
  const next = await write('Second', previous, {name: 'Second', seedExperimentalLogo: 'ipfs://logo'})
  expect(next.status).toBe(200)
  expect((await read('Resource', {id: home})).document.metadata).toEqual({
    name: 'Second', summary: 'First summary', seedExperimentalLogo: 'ipfs://logo',
  })
  expect((await read('Resource', {id: `${home}?v=${first.version}`})).document).toEqual(initial)
})


test('native story fixture carries a signed nonempty body through later metadata-only writes', async () => {
  const version = await seedSpaceIdentityFixture()
  const initial = (await read('Resource', {id: home})).document
  expect(initial.version).toBe(version)
  expect(initial.content).toEqual([{block: identityFixtureBlock}])
  const previous = previousProfile(initial, await read('ListChanges', {targetId: home}))
  const next = await write('After', previous, {name: 'After'})
  expect(next.status).toBe(200)
  const actual = (await read('Resource', {id: home})).document
  expect(actual.content).toEqual(initial.content)
  expect(actual.metadata).toEqual({name: 'After', summary: initial.metadata.summary})
})
