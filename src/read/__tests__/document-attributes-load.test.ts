import {afterEach, expect, test} from 'bun:test'
import {cidFromBytes, keyPairFromMnemonic} from '../../crypto'
import {decode, encode} from '../../crypto/cbor'
import {saveKey, type SecretStore} from '../../identity'
import {loadDocumentAttributes, saveDocumentAttributes, hasPendingDocumentAttributes} from '../document-attributes'

const server = 'https://node.example'
const pair = keyPairFromMnemonic('legal winner thank year wave sausage worth useful legal winner thank yellow')
const account = pair.accountId,
  path = '/note',
  id = `hm://${account}${path}`
const cid = (s: string) => String(cidFromBytes(encode({s})))
const genesis = cid('genesis'),
  schemaCid = cid('schema')
const original = globalThis.fetch
afterEach(() => {
  globalThis.fetch = original
})
function setup() {
  let raw = ''
  const store: SecretStore = {
    get: () => raw,
    set: (_, v) => {
      raw = v
    },
    forget: () => {
      raw = ''
    },
  }
  saveKey(store, pair, 'Owner', 1)
  const doc = {
    account,
    path,
    genesis,
    version: genesis,
    generationInfo: {genesis, generation: 7},
    visibility: 'PUBLIC',
    metadata: {name: 'Note'} as Record<string, any>,
  }
  const grant = {id: cid('grant'), account, delegate: 'writer', role: 'WRITER', path: '', isExact: false}
  const schema = {
    type: 'hm://hyper.media/struct',
    properties: {due: {required: true, value: {type: 'hm://hyper.media/date'}}},
  }
  const fake = {
    type: 'document',
    parent: {} as Record<string, any>,
    schema,
    grant,
    doc,
    urls: [] as string[],
    sent: [] as Uint8Array[],
  }
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const u = new URL(url),
      key = u.pathname.slice(5),
      target = u.searchParams.get('id') ?? ''
    fake.urls.push(url)
    let data: unknown
    if (key === 'Resource') {
      if (target === `hm://${account}`) data = {type: 'document', document: {...doc, path: '', metadata: fake.parent}}
      else if (target === 'hm://types/dates')
        data = {type: 'document', document: {metadata: {schemaDefinition: 'ipfs://' + schemaCid}}}
      else data = {type: fake.type, document: doc}
    } else if (key === 'ListChanges')
      data = {latestVersion: genesis, changes: [{id: genesis, deps: [], createTime: '2026-01-01T00:00:00Z'}]}
    else if (key === 'GetCID' && u.searchParams.get('cid') === schemaCid) data = {value: schema}
    else if (key === 'ListCapabilities' && u.searchParams.get('targetId') === id) data = {capabilities: [grant]}
    else if (key === 'PublishBlobs') {
      fake.sent.push(init?.body as Uint8Array)
      return new Response('', {status: 503})
    } else throw new Error('Unexpected read ' + url)
    return Response.json({json: data})
  }) as typeof fetch
  return {
    ...fake,
    store,
    wire: fake,
    load: (v = '', who = account) => loadDocumentAttributes(server, account, path, v, who),
  }
}
const edit = [{key: ['name'], value: 'Edited'}]

test('a pinned selector stays read-only even when it names today’s head; redirects and path substitution fail closed', async () => {
  const t = setup(),
    session = await t.load(genesis)
  expect(session.canWrite).toBe(false)
  expect(new URL(t.urls[0]!).searchParams.get('id')).toBe(`${id}?v=${genesis}`)
  await expect(saveDocumentAttributes(t.store, session, edit, () => true, 123)).rejects.toThrow(/pinned/i)
  await expect(t.load(cid('other'))).rejects.toThrow(/version/)
  t.wire.type = 'redirect'
  await expect(t.load()).rejects.toThrow(/exact/)
  t.wire.type = 'document'
  t.doc.path = '/another'
  await expect(t.load()).rejects.toThrow(/exact/)
  expect(t.sent).toHaveLength(0)
})

test('only the intended account’s exact or recursive writer/agent grants confer write access', async () => {
  const t = setup()
  expect((await t.load('', 'writer')).canWrite).toBe(true)
  t.grant.isExact = true
  expect((await t.load('', 'writer')).canWrite).toBe(false)
  t.grant.path = path
  expect((await t.load('', 'writer')).canWrite).toBe(true)
  t.grant.account = 'someoneelse'
  expect((await t.load('', 'writer')).canWrite).toBe(false)
})

test('preserves explicit private visibility; unknown visibility or a privacy transition cannot publish', async () => {
  const t = setup()
  t.doc.visibility = 'UNSPECIFIED'
  expect((await t.load()).canWrite).toBe(false)
  t.doc.visibility = 'PRIVATE'
  const session = await t.load()
  t.doc.visibility = 'PUBLIC'
  await expect(saveDocumentAttributes(t.store, session, edit, () => true, 123)).rejects.toThrow(/visibility/)
  expect(t.sent).toHaveLength(0)
  t.doc.visibility = 'PRIVATE'
  await expect(saveDocumentAttributes(t.store, session, edit, () => true, 123)).rejects.toThrow(/503/)
  expect(hasPendingDocumentAttributes(session)).toBe(true)
  expect(decode<any>(decode<any>(t.sent[0]!).blobs[1].data).visibility).toBe('Private')
})

test('a newly inherited required date is checked against the rebased draft, not the opening schema', async () => {
  const t = setup(),
    session = await t.load()
  expect(session.schema).toBeNull()
  t.parent.childAttributesSchema = 'hm://types/dates'
  const inherited = await t.load()
  expect(inherited.schemaSource).toBe('inherited')
  expect(inherited.schema?.properties.due.required).toBe(true)
  await expect(saveDocumentAttributes(t.store, session, edit, () => true, 123)).rejects.toThrow('due is required')
  await expect(
    saveDocumentAttributes(t.store, session, [{key: ['due'], value: '2026-02-29'}], () => true, 123),
  ).rejects.toThrow(/date/)
  expect(t.sent).toHaveLength(0)
  t.doc.metadata.attributesSchema = 'ipfs://' + schemaCid
  expect((await t.load()).schemaSource).toBe('own')
})
