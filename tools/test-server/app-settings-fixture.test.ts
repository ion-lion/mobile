import {afterAll, beforeEach, expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {handle} from './routes'
import {readSettingsFixture} from './app-settings-fixture'
import {decode, encode} from '../../src/crypto/cbor'
import {
  cidFromBytes,
  keyPairFromMnemonic,
  keyPairFromPrivateKey,
  principalFromEd25519,
  sign,
} from '../../src/crypto/index'
import {saveKey, type SecretStore} from '../../src/identity/index'
import {loadAppSettings, saveAppSettings} from '../../src/read/app-settings'
import {loadDoc} from '../../src/read/load'
import {newConfigRow} from '../../src/read/app-config'

const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handle})
const base = `http://localhost:${server.port}`
const control = (action: string, body: object) =>
  fetch(`http://127.0.0.1:${server.port}/app-settings-fixture/${action}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  })
const key = keyPairFromMnemonic('crop heart hover knee metal lucky tackle stone castle defense step bulk')
const appId = `hm://${key.accountId}/settings-app`
const resource = async () =>
  (await (await fetch(`${base}/api/Resource?id=${encodeURIComponent(appId)}`)).json()).json.document
const secrets = new Map<string, string>()
const store: SecretStore = {
  get: (k) => secrets.get(k) ?? null,
  set: (k, v) => {
    secrets.set(k, v)
  },
  forget: (k) => {
    secrets.delete(k)
  },
}
const now = Date.parse('2026-01-01T12:00:00Z')
saveKey(store, key, 'Fixture owner', now)
beforeEach(async () => {
  expect((await control('reset', {})).ok).toBe(true)
})
afterAll(() => server.stop(true))

test('App Settings leaves the shared Me and bookmark account profile alone', () => {
  const shared = keyPairFromMnemonic('abandon '.repeat(11) + 'about').accountId
  expect(readSettingsFixture(new URL(`/api/Account?id=${shared}`, base))).toBeNull()
})

test('reader sees the synthetic app and owner without a signing identity', async () => {
  const doc = await loadDoc(base, appId.slice('hm://'.length))
  expect(doc).toMatchObject({title: 'Weather app', summary: 'Forecasts', error: '', authors: [{name: 'Fixture owner'}]})
  const page = await loadAppSettings(store, {appId, account: '', pinned: false, version: doc.version, server: base}, now)
  expect(page.canEdit).toBe(false)
  expect(page.requirements.host).toBe('unknown')
})

test('real client submits and reads signed metadata and schemas; faults neither accept nor repeat a publication', async () => {
  const before = await resource()
  const target = {appId, account: key.accountId, server: base, version: before.version, pinned: false}
  const read = () => loadAppSettings(store, target, now)
  expect((await control('fault', {schema: true})).ok).toBe(true)
  await expect(read()).rejects.toThrow('schema')
  await control('fault', {schema: false})
  const page = await read()
  expect(page.canEdit).toBe(true)
  expect(page.requirements).toMatchObject({host: 'stopped', missing: {public: ['city'], private: ['token']}})
  const rows = {
    public: [...page.rows.public, {...newConfigRow(page.rows), name: 'region'}],
    private: [...page.rows.private, {...newConfigRow(page.rows), name: 'providerToken'}],
  }
  const save = () => saveAppSettings(store, target, page.base, {...page, name: 'First edit', rows}, now)
  await control('fault', {publish: true})
  await expect(save()).rejects.toThrow('refused')
  expect(await resource()).toEqual(before)
  await control('fault', {publish: false})
  await control('fault', {afterPublishRead: true})
  const receipt = await save()
  expect(receipt.page).toBeNull()
  expect((await control('assert', {publishes: 1})).ok).toBe(true)
  await control('fault', {afterPublishRead: false})
  const next = {...target, version: receipt.version}
  const confirmed = await loadAppSettings(store, next, now)
  expect(confirmed.requirements.missing).toEqual({public: ['city', 'region'], private: ['token', 'providerToken']})
  const published = await resource()
  expect(published.metadata).toMatchObject({
    name: 'First edit',
    summary: before.metadata.summary,
    publicConfig: before.metadata.publicConfig,
  })
  const second = await saveAppSettings(store, next, confirmed.base, {...confirmed, summary: 'Second edit'}, now)
  expect(second.page?.name).toBe('First edit')
  expect((await resource()).metadata).toEqual({...published.metadata, summary: 'Second edit'})
  expect((await control('assert', {publishes: 2})).ok).toBe(true)
})

const packed = (value: object) => {
  const data = encode(value)
  return {cid: cidFromBytes(data).toString(), data}
}
function signed(value: object, signer = key) {
  const unsigned = {...value, signer: principalFromEd25519(signer.publicKey), sig: new Uint8Array(64)}
  return packed({...unsigned, sig: sign(signer.privateKey, encode(unsigned))})
}

test('rejects wrong hashes, signatures, principals, links, metadata and extras without applying partial edits', async () => {
  const before = await resource()
  const genesis = CID.parse(before.genesis)
  const op = (name: string) => ({type: 'SetAttributes', attrs: [{key: [name], value: 'Changed'}]})
  const change = {type: 'Change', ts: now, genesis, deps: [genesis], depth: 1, body: {ops: [op('name')], opCount: 1}}
  const good = signed(change)
  const ref = {
    type: 'Ref',
    ts: now,
    genesisBlob: genesis,
    heads: [CID.parse(good.cid)],
    generation: 1,
    path: before.path,
  }
  const goodRef = signed(ref)
  const stranger = keyPairFromPrivateKey(new Uint8Array(32).fill(8))
  const withRef = (c: typeof good) => [c, signed({...ref, heads: [CID.parse(c.cid)]})]
  const invalidate = (blob: typeof good) => packed({...decode<object>(blob.data), sig: new Uint8Array(64)})
  const send = (blobs: (typeof good)[]) =>
    fetch(`${base}/api/PublishBlobs`, {
      method: 'POST',
      headers: {'Content-Type': 'application/cbor'},
      body: encode({blobs}),
    })
  for (const blobs of [
    [{...good, cid: goodRef.cid}, goodRef],
    withRef(invalidate(good)),
    [good, invalidate(goodRef)],
    withRef(signed(change, stranger)),
    [good, signed(ref, stranger)],
    [good, signed({...ref, path: '/other'})],
    [good, signed({...ref, heads: [genesis]})],
    [good, signed({...ref, redirect: '/other'})],
    withRef(signed({...change, deps: []})),
    withRef(signed({...change, body: {ops: [op('name'), op('publicConfig')], opCount: 2}})),
    withRef(signed({...change, body: {ops: [op('privateConfigSchema')], opCount: 1}})),
    [good, goodRef, packed({extra: true})],
  ])
    expect((await send(blobs)).status).toBe(400)
  expect((await control('assert', {publishes: 0})).ok).toBe(true)
  expect(await resource()).toEqual(before)
  expect((await send([good, goodRef])).ok).toBe(true)
  expect((await send([good, goodRef])).ok).toBe(false) // stale base / replay
  expect((await control('assert', {publishes: 1})).ok).toBe(true)
})
