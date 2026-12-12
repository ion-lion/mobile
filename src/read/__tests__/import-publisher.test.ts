import {expect, test} from 'bun:test'
import {cidFromBytes, verifyBlob} from '../../crypto/blob'
import {decode} from '../../crypto/cbor'
import {createChangeOps} from '../../crypto/change'
import {keyPairFromPrivateKey, principalFromEd25519} from '../../crypto/primitives'
import {saveKey, type SecretStore} from '../../identity'
import type {ImportPost} from '../import-api'
import {importPublisher} from '../import-publisher'
import {createImportSessions} from '../import-session'
import type {PlannedImport} from '../import-plan'

const pair = keyPairFromPrivateKey(new Uint8Array(32).fill(7))
const target = {server: 'https://seed.example', account: pair.accountId, path: ['notes'], signer: pair.accountId}
const genesis = cidFromBytes(new Uint8Array([1]))
const heads = [2, 3].map((n) => cidFromBytes(new Uint8Array([n])))
const base = heads.map(String).sort().join('.')
const ts = 1800000000000
const entry: PlannedImport = {title: 'Imported', path: ['post'], destination: ['notes', 'post'], expectedVersion: base,
  blocks: [{block: {id: 'md000001', type: 'Paragraph', text: 'New body'}, children: [
    {block: {id: 'md000002', type: 'Paragraph', text: 'Child'}},
  ]}]}

function fixture({status = 200, wrongDeps = false, loseAck = false, wrongTarget = false, switchSigner = false} = {}) {
  let value: string | null = null
  const store: SecretStore = {get: () => value, set: (_, next) => { value = next }, forget: () => { value = null }}
  saveKey(store, pair, 'Fixture', 1)
  let signer = pair.accountId
  let version = base
  const requests: string[] = []
  const submissions: Uint8Array[] = []
  let prepare: any
  const post: ImportPost = async (url, init) => {
    requests.push(url)
    expect(init.redirect).toBe('error')
    if (url.endsWith('/PrepareDocumentChange')) {
      prepare = decode(init.body as Uint8Array)
      if (switchSigner) signer = ''
      const {unsignedBytes} = createChangeOps({ops: [], timestampMs: ts, genesisCid: genesis,
        deps: wrongDeps ? [genesis] : [...heads].reverse(), depth: 4})
      return Response.json({json: {unsignedChange: [...unsignedBytes]},
        meta: {values: {unsignedChange: [['typed-array', 'Uint8Array']]}}})
    }
    expect(url).toBe(`${target.server}/api/PublishDocumentOverwrite`)
    const bytes = (init.body as Uint8Array).slice()
    submissions.push(bytes)
    const {blobs} = decode<{blobs: {cid: string; data: Uint8Array}[]}>(bytes)
    if (status !== 200) return new Response(null, {status})
    version = blobs[0]!.cid
    if (loseAck && submissions.length === 1) throw new Error('Lost response')
    return Response.json({json: {cids: blobs.map(({cid}) => cid)}})
  }
  const port = importPublisher(() => ({account: signer, store}), () => ts, async (server, key, query) => {
    expect(server).toBe(target.server)
    expect(key).toBe('Resource')
    const path = String(query.id).slice(`hm://${target.account}/`.length).split('/')
    const child = path.length > 1
    return {type: 'document', id: {uid: target.account, path}, document: {account: target.account,
      path: child && wrongTarget ? '/unrelated' : `/${path.join('/')}`, version, visibility: 'PUBLIC', genesis: String(genesis),
      generationInfo: {genesis: String(genesis), generation: 1234n},
      content: child ? [{block: {id: 'md000001'}, children: [{block: {id: 'oldChild'}}]}] : []}}
  }, post)
  return {port, requests, submissions, get prepare() {return prepare}, changeVersion: () => {version = String(genesis)}}
}

test('WordPress overwrite prepares against all previewed heads, then sends the signed replacement pair', async () => {
  const f = fixture()
  expect(await f.port.publish(target, entry)).toEqual({address: `hm://${target.account}/notes/post`})
  expect(f.prepare).toMatchObject({account: target.account, path: '/notes/post', baseVersion: base, visibility: 3})
  const ops = f.prepare.changes.map(({op}: any) => op)
  const root = ops[2].value.id
  const child = ops[4].value.id
  expect(new Set([root, child, 'md000001', 'md000002']).size).toBe(4)
  expect(ops).toEqual([
    {case: 'setMetadata', value: {key: 'name', value: 'Imported'}},
    {case: 'deleteBlock', value: 'md000001'},
    {case: 'replaceBlock', value: {id: root, type: 'Paragraph', text: 'New body'}},
    {case: 'moveBlock', value: {blockId: root, parent: '', leftSibling: ''}},
    {case: 'replaceBlock', value: {id: child, type: 'Paragraph', text: 'Child'}},
    {case: 'moveBlock', value: {blockId: child, parent: root, leftSibling: ''}},
  ])
  const {expectedVersion, blobs} = decode<any>(f.submissions[0]!)
  expect(expectedVersion).toBe(base)
  expect(blobs).toHaveLength(2)
  for (const {cid, data} of blobs) {
    expect(verifyBlob(data)).toBe(true)
    expect(cid).toBe(String(cidFromBytes(data)))
  }
  const change = decode<any>(blobs[0].data)
  expect(change.deps.map(String).sort().join('.')).toBe(base)
  expect(change.genesis.toString()).toBe(String(genesis))
  const ref = decode<any>(blobs[1].data)
  expect(ref).toMatchObject({path: '/notes/post', generation: 1234, visibility: 'Public', signer: principalFromEd25519(pair.publicKey)})
  expect(ref.heads.map(String)).toEqual([blobs[0].cid])
  expect(ref.genesisBlob.toString()).toBe(String(genesis))
})

for (const status of [409, 501, 500]) test(`overwrite HTTP ${status} does not fall back to another write`, async () => {
  const f = fixture({status})
  await expect(f.port.publish(target, entry)).rejects.toThrow(status === 409 ? 'changed since preview' : `HTTP ${status}`)
  expect(f.requests).toEqual(['PrepareDocumentChange', 'PublishDocumentOverwrite'].map(key => `${target.server}/api/${key}`))
})

test('rejects a stale base, unplanned path, wrong resource, changed signer or wrong prepared dependencies', async () => {
  const stale = fixture()
  stale.changeVersion()
  await expect(stale.port.publish(target, entry)).rejects.toThrow('changed since preview')
  await expect(stale.port.publish(target, {...entry, destination: ['unrelated']})).rejects.toThrow('Invalid import destination')
  expect(stale.requests).toEqual([])
  const wrong = fixture({wrongTarget: true})
  await expect(wrong.port.publish(target, entry)).rejects.toThrow('changed since preview')
  expect(wrong.requests).toEqual([])
  const signer = fixture({switchSigner: true})
  await expect(signer.port.publish(target, entry)).rejects.toThrow('signing identity has changed')
  expect(signer.requests).toHaveLength(1)
  const deps = fixture({wrongDeps: true})
  await expect(deps.port.publish(target, entry)).rejects.toThrow('does not match')
  expect(deps.requests).toHaveLength(1)
})

test('lost overwrite acknowledgement requires renewed consent and exact replay, never create or reprepare', async () => {
  const f = fixture({loseAck: true})
  const session = createImportSessions(f.port, {allowOverwrite: true}).open(target)!
  await session.prepare(async () => ({source: 'wxr', sourceName: 'wordpress.xml', candidates: [entry], skipped: 0}))
  expect(session.sheet().rows).toEqual([])
  await session.setOverwrite(true)
  await session.confirm()
  expect(session.snapshot().phase).toBe('partial')
  await session.retryRemaining()
  expect(session.sheet().rows).toEqual([])
  await expect(f.port.publish(target, {...entry, expectedVersion: null})).rejects.toThrow('original publish')
  await session.setOverwrite(true)
  await session.confirm()
  expect(session.snapshot().phase).toBe('complete')
  expect(f.requests.map(url => new URL(url).pathname)).toEqual([
    '/api/PrepareDocumentChange', '/api/PublishDocumentOverwrite', '/api/PublishDocumentOverwrite',
  ])
  expect(f.submissions[1]).toEqual(f.submissions[0]!)
})
