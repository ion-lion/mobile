import {afterEach, beforeEach, expect, test} from 'bun:test'
import {decode, encode} from '../../src/crypto/cbor'
import {createRepublishRef, keyPairFromMnemonic, signerFromKeyPair} from '../../src/crypto'
import {saveKey} from '../../src/identity'
import {api} from '../../src/read/client'
import {docDestinations} from '../../src/read/doc-destinations'
import {loadDuplicateDraft} from '../../src/read/duplicate-draft'
import {loadDoc} from '../../src/read/load'
import {republishDocument, verifyRepublish} from '../../src/read/republish'
import {profileAccount} from './profile-fixture'
import {handle} from './routes'

const origin = 'http://127.0.0.1:4790'
const home = `hm://${profileAccount}`
const notes = `${home}/notes`
const source = `${notes}/source`
const mirror = `${home}/field-mirror`
const pin = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const sourceAddress = {uid: profileAccount, path: ['notes', 'source']}
const destination = {uid: profileAccount, path: ['field-mirror']}
const key = keyPairFromMnemonic('legal winner thank year wave sausage worth useful legal winner thank yellow') // public vector
const nowMs = 1_798_000_000_000
const originalFetch = globalThis.fetch
const control = (name: string) => handle(new Request(`${origin}/doc04/${name}`, {method: 'POST', body: '{}'}))
const resource = (id: string) => api(origin, 'Resource', {id})
const send = (data: Uint8Array) => handle(new Request(`${origin}/api/PublishBlobs`, {
  method: 'POST', headers: {'Content-Type': 'application/cbor'}, body: encode({blobs: [{data}]}),
}))
let forwarded: string[]
let publishStatuses: number[]

beforeEach(async () => {
  forwarded = []
  publishStatuses = []
  globalThis.fetch = (async (input: string | Request | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    if (new URL(request.url).origin !== origin) {
      forwarded.push(request.url)
      return Response.json({proxy: true})
    }
    const response = await handle(request)
    if (request.method === 'POST' && new URL(request.url).pathname === '/api/PublishBlobs') publishStatuses.push(response.status)
    return response
  }) as typeof fetch
  expect((await control('start')).status).toBe(200)
})
afterEach(async () => {
  await control('reset')
  globalThis.fetch = originalFetch
})

test('reader opens both revisions, duplicate is read-only, and a lost write is confirmed without another publish', async () => {
  expect(await loadDoc(origin, source)).toMatchObject({title: 'Latest field notes', error: ''})
  expect(await loadDoc(origin, `${source}?v=${pin}`)).toMatchObject({title: 'Archived field notes', version: pin, error: ''})
  expect(await loadDuplicateDraft(origin, profileAccount, sourceAddress, pin)).toMatchObject({
    parent: {account: profileAccount, path: ['notes']}, title: 'Archived field notes Copy', visibility: 'PUBLIC',
  })
  expect((await control('assert-draft')).status).toBe(200)
  expect(await docDestinations(origin, profileAccount, 'doc04')).toMatchObject({
    spaces: [{uid: profileAccount, title: 'Fixture home'}], error: '',
  })
  expect((await control('reveal')).status).toBe(409)

  let secret = ''
  const store = {get: () => secret, set: (_: string, value: string) => { secret = value }, forget: () => { secret = '' }}
  saveKey(store, key, 'Public vector', nowMs)
  expect(await republishDocument({server: origin, account: profileAccount, source: sourceAddress,
    parent: {uid: profileAccount, path: []}, segment: 'field-mirror', nowMs}, store)).toMatchObject({status: 'unconfirmed'})
  expect(publishStatuses).toEqual([503])
  expect((await control('reveal')).status).toBe(409) // the vacant-address preflight did not count
  expect(await verifyRepublish(origin, destination, sourceAddress)).toMatchObject({status: 'unconfirmed'})
  expect((await control('reveal')).status).toBe(200)
  expect(await verifyRepublish(origin, destination, sourceAddress)).toMatchObject({status: 'published', url: mirror})
  expect(await loadDoc(origin, mirror)).toMatchObject({title: 'Latest field notes', path: 'field-mirror', error: ''})
  expect(await (await control('assert-mirror')).json()).toMatchObject({ok: true, posts: 1, hiddenDestinationReads: 2})
  expect(publishStatuses).toEqual([503])
  expect(forwarded).toEqual([])

  // After finish both the public proxy and the unrelated profile fixture get their routes back.
  expect(await api(origin, 'Unknown', {})).toEqual({proxy: true})
  expect(forwarded).toEqual(['https://hyper.media/api/Unknown'])
  const profileControl = await handle(new Request(`${origin}/profile-fixture/assert-updated`, {method: 'POST'}))
  expect(await profileControl.json()).toMatchObject({ok: expect.any(Boolean)})
})

test('invalid and extra posts cannot satisfy reveal, and active unknown Seed traffic stays local', async () => {
  expect((await handle(new Request(`${origin}/api/Unknown`))).status).toBe(404)
  expect((await handle(new Request(`${origin}/hm/not-a-fixture`))).status).toBe(404)
  const genesis = (await resource(source)).document.genesis
  const {blobs} = await createRepublishRef({space: profileAccount, path: '/field-mirror', genesis,
    targetSpace: profileAccount, targetPath: '/notes/source', generation: nowMs, timestampMs: nowMs}, signerFromKeyPair(key))
  const data = blobs[0]!.data
  const tampered = encode({...decode<Record<string, unknown>>(data), sig: new Uint8Array(64)})
  expect((await send(tampered)).status).toBe(409)
  expect((await control('assert-draft')).status).toBe(409)
  expect((await send(data)).status).toBe(503)
  expect((await resource(mirror)).type).toBe('not-found')
  expect((await resource(mirror)).type).toBe('not-found')
  expect((await control('reveal')).status).toBe(409)
  expect((await control('assert-mirror')).status).toBe(409)
  expect(await (await control('reveal')).json()).toEqual({error: 'Start the DOC04 fixture first.'})
  expect(forwarded).toEqual([])
  expect((await control('start')).status).toBe(200)
  expect((await control('assert-draft')).status).toBe(200)
  expect((await resource(mirror)).type).toBe('not-found')
  expect((await send(data)).status).toBe(503)
  expect((await send(data)).status).toBe(503)
  await resource(mirror)
  await resource(mirror)
  const duplicate = await control('reveal')
  expect(duplicate.status).toBe(409)
  expect(await duplicate.json()).toMatchObject({posts: 2, validRefs: 2, hiddenDestinationReads: 2})
})
