// Run with a disposable isolated Seed daemon including signed create and overwrite.
import assert from 'node:assert/strict'
import {keyPairFromPrivateKey} from '../../src/crypto/primitives'
import {saveKey} from '../../src/identity'
import {publishProfile} from '../../src/profile/load'
import {api} from '../../src/read/client'
import {importMarkdown} from '../../src/read/import-markdown'
import {previewImport, importJob} from '../../src/read/import-plan'
import {importPublisher} from '../../src/read/import-publisher'

const server = new URL(process.argv[2] || '')
if (server.protocol !== 'http:' || server.hostname !== '127.0.0.1' || server.pathname !== '/') throw new Error('Pass the isolated lane’s loopback HTTP origin.')
const pair = keyPairFromPrivateKey(new Uint8Array(32).fill(27))
const values = new Map<string, string>()
const store = {get: (name: string) => values.get(name) ?? null, set: (name: string, value: string) => {values.set(name, value)}, forget: (name: string) => {values.delete(name)}}
const now = Date.now()
saveKey(store, pair, 'Import fixture', now)
const target = {server: server.origin, account: pair.accountId, path: [], signer: pair.accountId}
if ((await api(server.origin, 'Resource', {id: `hm://${pair.accountId}`})).type === 'not-found') {
  const profile = await publishProfile(store, server.origin, pair.accountId, 'Import fixture', '', now)
  if (!profile.ok) {
    // The Account endpoint can retain its pre-bootstrap answer; verify the document directly.
    const root = await api(server.origin, 'Resource', {id: `hm://${pair.accountId}`})
    assert.equal(root.document?.metadata?.name, 'Import fixture', profile.error)
  }
}
const doc = importMarkdown('# Import fixture\n\n## Heading\n\n- [one](https://example.com/)\n- two\n\n```js\nconst n = 1\n```\n')
const candidate = {...doc, path: [`import-${now}`]}
let active = pair.accountId
let lost = true
let request: Uint8Array | undefined
let clock = now
const port = importPublisher(() => ({account: active, store}), () => ++clock, api, async (url, init) => {
  assert.equal(url, `${server.origin}/api/PublishNewDocument`)
  const bytes = init?.body as Uint8Array
  if (request) assert.deepEqual(bytes, request)
  else request = bytes.slice()
  const response = await fetch(url, init)
  assert.equal(response.ok, true, await response.clone().text())
  if (lost) { lost = false; throw new Error('Lost acknowledgement') }
  return response
})
const policy = {source: 'file', overwrite: false} as const
const plan = await previewImport(target, [candidate], policy, port)
assert.equal(plan.ready.length, 1)
active = ''
assert.match((await importJob(plan, port)()).failed?.reason ?? '', /identity/)
active = pair.accountId
assert.equal((await importJob(plan, port)()).failed?.reason, 'Lost acknowledgement')
const retry = await previewImport(target, [candidate], policy, port)
assert.equal(retry.ready.length, 1)
const {published, failed} = await importJob(retry, port)()
assert.equal(failed, undefined)
const address = published[0]!.address
const res = await api(server.origin, 'Resource', {id: address})
assert.equal(res.type, 'document')
assert.equal(res.document.metadata.name, 'Import fixture')
assert.ok(res.document.authors.includes(pair.accountId))
const expected = doc.blocks
const check = (actual: any[], nodes: typeof expected) => {
  assert.equal(actual.length, nodes.length)
  for (const [index, {block, children}] of nodes.entries()) {
    const read = actual[index].block
    assert.equal(read.id, block.id)
    assert.equal(read.type, block.type)
    assert.equal(read.text || '', block.text || '')
    for (const [k, v] of Object.entries(block.attributes ?? {})) assert.deepEqual(read.attributes?.[k], v)
    assert.deepEqual((read.annotations ?? []).map((a: any) => ({type: a.type, starts: a.starts, ends: a.ends, ...(a.link ? {link: a.link} : {})})), block.annotations ?? [])
    check(actual[index].children ?? [], children ?? [])
  }
}
check(res.document.content, expected)
const conflictPort = importPublisher(() => ({account: active, store}), () => ++clock)
await assert.rejects(() => conflictPort.publish(target, plan.ready[0]!), /already taken/)
assert.equal((await api(server.origin, 'Resource', {id: address})).document.version, res.document.version)
console.log('PASS: signed body read-back (heading, nested list, link, code), signer change stopped, exact replay recovered, conflicting write rejected')

const replacement = {...importMarkdown('# Replacement fixture\n\nVersion-checked body.\n'), path: candidate.path}
const overwritePolicy = {source: 'wxr', overwrite: true} as const
const overwrite = await previewImport(target, [replacement], overwritePolicy, conflictPort)
assert.equal(overwrite.ready[0]?.expectedVersion, res.document.version)
const overwritten = await importJob(overwrite, conflictPort)()
assert.equal(overwritten.failed, undefined, overwritten.failed?.reason)
assert.equal(overwritten.published[0]?.address, address)
const next = await api(server.origin, 'Resource', {id: address})
assert.notEqual(next.document.version, res.document.version)
assert.equal(next.document.metadata.name, 'Replacement fixture')
assert.ok(next.document.authors.includes(pair.accountId))
assert.equal(next.document.content[0].block.text, 'Version-checked body.')
const original = await api(server.origin, 'Resource', {id: `${address}?v=${res.document.version}`})
assert.equal(original.document.metadata.name, 'Import fixture')
const stale = await importJob(overwrite, importPublisher(() => ({account: active, store}), () => ++clock))()
assert.ok(stale.failed)
assert.equal((await api(server.origin, 'Resource', {id: address})).document.version, next.document.version)
console.log('PASS: signed overwrite replaced body and title, preserved history, and rejected the stale preview')
