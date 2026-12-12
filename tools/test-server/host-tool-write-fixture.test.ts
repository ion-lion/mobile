import {expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {cidFromBytes, createChange, createChangeOps, createVersionRef, signerFromKeyPair} from '../../src/crypto'
import {decode, encode} from '../../src/crypto/cbor'
import {saveKey, type SecretStore} from '../../src/identity'
import {canWriteHostTools, toolWriteReview, writeHostTool} from '../../src/read/host-tool-write'
import {hostToolWriteFixture as fixture} from './host-tool-write-fixture'
import {handle} from './routes'

const now = Date.parse('2026-01-01T00:00:00Z')
const ok = {error: '', stale: false}

async function inFixture(run: (origin: string, keys: SecretStore) => Promise<void>) {
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handle})
  const records = new Map<string, string>()
  const keys = {
    get: (name: string) => records.get(name) ?? null,
    set: (name: string, data: string) => { records.set(name, data) },
    forget: (name: string) => { records.delete(name) },
  }
  saveKey(keys, fixture.writer, 'Fixture writer', now)
  try {
    await run(`http://127.0.0.1:${server.port}`, keys)
  } finally {
    server.stop(true)
  }
}

const control = (origin: string, flow: string, body: unknown) => fetch(`${origin}/host-tool-write-fixture/${flow}`, {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
})
const resource = async (origin: string, ref: string) => {
  const res = await fetch(`${origin}/api/Resource?id=${encodeURIComponent(ref)}`)
  expect(res.status).toBe(200)
  return (await res.json()).json.document
}
async function write(origin: string, keys: SecretStore, host: string, kind: string, url: string, version = '') {
  const displayed = await resource(origin, host)
  const review = toolWriteReview(displayed, displayed.content.find(({block}: any) => block.link === url)?.block)
  return writeHostTool(keys, origin, host.slice(5), fixture.writer.accountId, {kind, url, version, review}, now)
}

async function check(origin: string, host: string, links: string[], attempts: number, accepted: number) {
  const res = await control(origin, `${host}/expect`, {links, attempts, accepted})
  expect(await res.json()).toEqual({links, attempts, accepted})
  expect(res.status).toBe(200)
}

test('App owner retries against the unchanged signed host and appends exactly one new card', () => inFixture(async (origin, keys) => {
  expect((await control(origin, 'app/reset', {failNext: true})).status).toBe(200)
  const host = fixture.appRef
  const before = await resource(origin, host)
  const link = before.content[1].block.link
  const latest = await resource(origin, `${host}/forecast`)
  expect((await write(origin, keys, host, 'update', link, latest.version)).error).toContain('has not confirmed')
  await check(origin, 'app', ['earlier-pin'], 1, 0)
  expect(await resource(origin, host)).toEqual(before)
  expect(await write(origin, keys, host, 'update', link, latest.version)).toEqual(ok)
  expect(await write(origin, keys, host, 'add', `${host}/companion`)).toEqual(ok)
  await check(origin, 'app', ['latest-pin', 'companion'], 3, 2)
  expect(await resource(origin, `${host}?v=${before.version}`)).toEqual(before)
}))

test('Agent accepts an exact-path writer capability for pin, follow, and remove without deleting the child', () => inFixture(async (origin, keys) => {
  expect((await control(origin, 'agent/reset', {})).status).toBe(200)
  const host = fixture.agentRef
  const link = `${host}/lookup`
  expect(await canWriteHostTools(keys, origin, host.slice(5), fixture.writer.accountId)).toBe(true)
  const latest = await resource(origin, link)
  expect(await write(origin, keys, host, 'pin', link, latest.version)).toEqual(ok)
  await check(origin, 'agent', ['latest-pin'], 1, 1)
  expect(await write(origin, keys, host, 'follow', `${link}?v=${latest.version}`)).toEqual(ok)
  await check(origin, 'agent', ['latest'], 2, 2)
  expect(await write(origin, keys, host, 'remove', link)).toEqual(ok)
  await check(origin, 'agent', [], 3, 3)
  expect(await resource(origin, link)).toEqual(latest)
}))

test('App refuses a publish with invalid signature even if the request carries the expected operation', () => inFixture(async (origin) => {
  expect((await control(origin, 'app/reset', {})).status).toBe(200)
  const before = await resource(origin, fixture.appRef)
  const signer = signerFromKeyPair(fixture.writer)
  const genesis = CID.parse(before.genesis)
  const change = await createChange(createChangeOps({genesisCid: genesis, deps: [genesis], depth: 1, timestampMs: now,
    ops: [{type: 'DeleteBlocks', blocks: ['tool0000']}]}).unsignedBytes, signer)
  const {blobs} = await createVersionRef({space: before.account, path: before.path, genesis: before.genesis,
    version: String(change.cid), generation: 0, timestampMs: now}, signer)
  const ref = decode<any>(blobs[0]!.data)
  ref.sig[0] ^= 1
  const data = encode(ref)
  const res = await fetch(`${origin}/api/PublishBlobs`, {method: 'POST', headers: {'Content-Type': 'application/cbor'},
    body: encode({blobs: [{cid: String(change.cid), data: change.bytes}, {cid: String(cidFromBytes(data)), data}]})})
  expect(res.status).toBe(422)
  await check(origin, 'app', ['earlier-pin'], 1, 0)
  expect(await resource(origin, fixture.appRef)).toEqual(before)
}))
