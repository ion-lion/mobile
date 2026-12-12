// Run against a fresh isolated Seed daemon: bun tools/test-space-settings-daemon.ts http://127.0.0.1:PORT
import assert from 'node:assert/strict'
import {encode} from '../src/crypto/cbor'
import {keyPairFromMnemonic, signerFromKeyPair} from '../src/crypto/index'
import {createHomePublishBlobs} from '../src/crypto/profile'
import {saveKey} from '../src/identity/index'
import {api} from '../src/read/client'
import {loadSpaceSettings, publishSpaceSettings} from '../src/read/space-settings-publish'

const origin = new URL(process.argv[2] ?? '')
assert.equal(origin.hostname, '127.0.0.1', 'The public fixture key must never publish to a real server')
const server = origin.origin
const pair = keyPairFromMnemonic('legal winner thank year wave sausage worth useful legal winner thank yellow')
const uid = pair.accountId
const clock = Date.now()
const values = new Map<string, string>()
const store = {get: (key: string) => values.get(key) ?? null, set: (key: string, value: string) => {values.set(key, value)}, forget: (key: string) => {values.delete(key)}}
saveKey(store, pair, 'Navigation fixture', clock)
const initial = await createHomePublishBlobs({account: uid, timestampMs: clock, ops: [
  {type: 'SetAttributes', attrs: [{key: ['name'], value: 'Navigation fixture'}, {key: ['summary'], value: 'Preserve this summary'}]},
  {type: 'ReplaceBlock', block: {id: 'body0001', type: 'Paragraph', text: 'Preserve this body'}},
  {type: 'MoveBlocks', parent: '', blocks: ['body0001']},
]}, signerFromKeyPair(pair))
const seeded = await fetch(`${server}/api/PublishBlobs`, {method: 'POST', headers: {'Content-Type': 'application/cbor'}, body: encode({blobs: initial.blobs}) as any})
assert.ok(seeded.ok, await seeded.text())
const A = {id: 'link0001', text: 'My Home', link: `hm://${uid}`}
const B = {id: 'link0002', text: 'External', link: 'https://example.org/'}
let tick = 0
for (const links of [[A, B], [B, A], [A], []]) {
  const current = await loadSpaceSettings(server, uid)
  assert.ok(current.live, current.error)
  const draft = {...current.navigation, links, headerLayout: 'Center' as const, contentWidth: 'L' as const, showOutline: false}
  const outcome = await publishSpaceSettings(store, server, uid, uid, {section: 'navigation', base: current.navigation, draft}, clock + ++tick)
  assert.ok(outcome.ok, outcome.error)
  assert.deepEqual((await loadSpaceSettings(server, uid)).navigation, draft)
  const {document} = await api(server, 'Resource', {id: `hm://${uid}`})
  assert.equal(document.content[0].block.text, 'Preserve this body')
  assert.equal(document.content.length, 1)
  assert.equal(document.metadata.name, 'Navigation fixture')
  assert.equal(document.metadata.summary, 'Preserve this summary')
}
const {general: base} = await loadSpaceSettings(server, uid)
const draft = {...base, showConversations: false, showActivity: false, showDocumentBrowser: false, showCollectionControls: false}
const wrong = await publishSpaceSettings(store, server, uid, '', {section: 'general', base, draft}, clock + ++tick)
assert.equal(wrong.ok, false)
assert.deepEqual((await loadSpaceSettings(server, uid)).general, base)
const saved = await publishSpaceSettings(store, server, uid, uid, {section: 'general', base, draft}, clock + ++tick)
assert.ok(saved.ok, saved.error)
assert.deepEqual((await loadSpaceSettings(server, uid)).general, draft)
console.log('Confirmed signed settings, add/reorder/remove/clear, preserved Home content, and refused non-owner.')
