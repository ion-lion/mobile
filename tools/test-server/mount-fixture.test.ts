import {afterAll, beforeAll, beforeEach, describe, expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {exactId, prepareMountWrite, publishMount, readMount, resource, type Target} from '../../src/agents/mount-document'
import {encode, decode} from '../../src/crypto/cbor'
import {keyPairFromPrivateKey, principalFromEd25519, sign} from '../../src/crypto/primitives'
import {type HMPublishBlobsInput} from '../../src/crypto/types'
import {api} from '../../src/read/client'
import {loadDoc} from '../../src/read/load'
import {handle} from './routes'

const OWNER = 'z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z'
const BASE = 'http://127.0.0.1:3068'
const DEDICATED = '/mount-dedicated'
const SHARED = '/mount-shared'
const NOW = Date.UTC(2026, 11, 7)
const signerFor = (fill: number) => {
  const key = keyPairFromPrivateKey(new Uint8Array(32).fill(fill))
  return {principal: principalFromEd25519(key.publicKey), sign: async (b: Uint8Array) => sign(key.privateKey, b)}
}
const owner = signerFor(7)
let http: ReturnType<typeof Bun.serve>
let server: string
let runner: string
const target = (path: string): Target => ({base: BASE, account: OWNER, id: `hm://${OWNER}${path}`, path, server})
const post = (path: string, body: unknown) => fetch(runner + '/mount-fixture/' + path, {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
})
const check = async (path: string, title: string, deleted: boolean, writes: number, status = 200) => {
  const response = await post('check', {path, title, deleted, writes})
  expect(response.status).toBe(status)
  return response.json()
}
const send = (request: HMPublishBlobsInput) => fetch(`${server}/api/PublishBlobs`, {
  method: 'POST', headers: {'Content-Type': 'application/cbor'}, body: encode(request) as BodyInit,
})
const rewriteRef = async (request: HMPublishBlobsInput, patch: Record<string, unknown>) => {
  const blobs = request.blobs.slice()
  const ref = decode<Record<string, unknown>>(blobs.pop()!.data)
  const next = {...ref, ...patch, sig: new Uint8Array(64)}
  next.sig = await owner.sign(encode(next))
  return {blobs: [...blobs, {data: encode(next)}]}
}

describe('localhost mounted-document fixture', () => {
  beforeAll(() => {
    http = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handle})
    server = `http://localhost:${http.port}`
    runner = `http://127.0.0.1:${http.port}`
  })
  beforeEach(async () => {
    expect((await post('reset', {})).status).toBe(200)
  })
  afterAll(() => http.stop(true))

  test('serves both mounts and ancillary APIs without replacing the existing local site', async () => {
    for (const [path, title] of [[DEDICATED, 'Dedicated fixture'], [SHARED, 'Shared fixture']] as const) {
      const mount = target(path)
      for (const url of [`${server}${path}`, `${server}/hm/${OWNER}${path}`]) {
        expect(await loadDoc(server, url)).toMatchObject({error: '', title, agentId: mount.id, agentServerUrl: BASE})
      }
      expect(await readMount(mount)).toMatchObject({title, visibility: '', generation: 0})
      expect(await api(server, 'ResourceMetadata', {id: mount.id})).toMatchObject({metadata: {name: title}})
      expect(await api(server, 'DocumentInfo', {id: mount.id})).toMatchObject({type: 'document', id: {uid: OWNER}})
      expect(await api(server, 'ListComments', {targetId: {id: mount.id}})).toEqual({comments: [], authors: {}})
      expect(await check(path, title, false, 0)).toEqual({ok: true, actual: {path, title, deleted: false, writes: 0}})
    }
    expect(await api(server, 'Account', {id: OWNER})).toMatchObject({type: 'account'})
    expect((await api(server, 'Query', {includes: [{space: OWNER, path: '', mode: 'Children'}]})).results).toHaveLength(2)
    const config = await (await fetch(`${server}/hm/api/config`)).json() as {registeredAccountUid: string}
    expect(config.registeredAccountUid).not.toBe(OWNER)
    expect(await api(server, 'Resource', {id: `hm://${config.registeredAccountUid}`})).toMatchObject({type: 'document'})
    expect(await api(server, 'Resource', {id: `hm://${config.registeredAccountUid}${DEDICATED}`})).toEqual({
      type: 'redirect', redirectTarget: target(DEDICATED).id,
    })
    expect((await check(DEDICATED, 'wrong', false, 0, 409)).actual.title).toBe('Dedicated fixture')
    expect((await post('check', {path: SHARED})).status).toBe(409)
  })

  test('applies actual mount-client writes and serves the new head and exact tombstone', async () => {
    const dedicated = target(DEDICATED)
    const original = await readMount(dedicated)
    const rename = await prepareMountWrite(dedicated, original, owner, NOW, 'Renamed dedicated')
    await publishMount(dedicated, rename)
    const renamed = await readMount(dedicated)
    expect(renamed).toEqual({...original, title: 'Renamed dedicated', version: rename.blobs[0]!.cid})
    expect(await api(server, 'ListChanges', {targetId: dedicated.id})).toEqual({
      latestVersion: renamed.version,
      changes: [{id: original.genesis, deps: []}, {id: renamed.version, deps: [original.version]}],
    })
    await check(DEDICATED, 'Renamed dedicated', false, 1)
    await check(SHARED, 'Shared fixture', false, 0)
    await publishMount(dedicated, await prepareMountWrite(dedicated, renamed, owner, NOW + 1, 'Renamed again'))
    const latest = await readMount(dedicated)
    const deletion = await prepareMountWrite(dedicated, latest, owner, NOW + 2)
    await publishMount(dedicated, deletion)
    const dead = await resource(dedicated)
    expect(dead.type).toBe('tombstone')
    expect(exactId(dedicated, dead.id)).toBe(true)
    await check(DEDICATED, 'Renamed again', true, 3)
    expect((await send(deletion)).status).toBe(409)
    expect((await api(server, 'Query', {includes: [{space: OWNER, path: '', mode: 'Children'}]})).results).toMatchObject([
      {id: {id: target(SHARED).id}},
    ])
    expect((await post('reset', {})).status).toBe(200)
    expect(await readMount(dedicated)).toEqual(original)
    await check(DEDICATED, 'Dedicated fixture', false, 0)
  })

  test('rejects invalid signatures, wrong-owner writes, and mismatched CID, head, path and tombstone', async () => {
    const dedicated = target(DEDICATED)
    const original = await readMount(dedicated)
    const rename = await prepareMountWrite(dedicated, original, owner, NOW, 'New title')
    const [change, ref] = rename.blobs
    const corrupted = decode<Record<string, unknown>>(change!.data)
    corrupted.sig = new Uint8Array(64)
    expect((await send({blobs: [{data: encode(corrupted)}, ref!]})).status).toBe(400)
    expect((await send(await prepareMountWrite(dedicated, original, signerFor(8), NOW, 'New title'))).status).toBe(400)
    expect((await send({blobs: [{...change!, cid: original.version}, ref!]})).status).toBe(400)
    expect((await send(await rewriteRef(rename, {heads: [CID.parse(original.version)]}))).status).toBe(400)
    expect((await send(await rewriteRef(rename, {path: SHARED}))).status).toBe(400)
    const tombstone = await prepareMountWrite(dedicated, original, owner, NOW)
    for (const patch of [{heads: [CID.parse(original.version)]}, {path: ''}, {generation: 1}, {redirect: 'hm://elsewhere'}]) {
      expect((await send(await rewriteRef(tombstone, patch))).status).toBe(400)
    }
    await check(DEDICATED, 'Dedicated fixture', false, 0)
    await check(SHARED, 'Shared fixture', false, 0)
    expect((await send(rename)).status).toBe(200)
    expect((await send(rename)).status).toBe(409)
    await check(DEDICATED, 'New title', false, 1)
  })
})
