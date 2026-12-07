import {afterEach, expect, test} from 'bun:test'
import {encode} from '@ipld/dag-cbor'
import {CID} from 'multiformats/cid'
import * as digest from 'multiformats/hashes/digest'
import {sha256} from '@noble/hashes/sha2.js'
import {blake2b} from '@noble/hashes/blake2.js'
import {serialize} from 'superjson'
import {isMissingPublic, loadDeclarations, parseConfigValue, type ConfigField} from '../declarations'

const hm = 'hm://hyper.media/'
const uid = 'z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK'
const host = `hm://${uid}/weather`,
  child = host + '/forecast',
  tool = `hm://${uid}/lib/units`
const server = 'https://fixture.test'
const cidOf = (bytes: Uint8Array, blake = false) =>
  CID.createV1(0x71, blake ? digest.create(0xb220, blake2b(bytes, {dkLen: 32})) : digest.create(0x12, sha256(bytes)))
const head = cidOf(encode({revision: 1})).toString(),
  pin = cidOf(encode({revision: 2})).toString()
const pinned = tool + '?v=' + pin
const orig = globalThis.fetch
afterEach(() => {
  globalThis.fetch = orig
})
function doc(url: string, metadata: any, content: any[] = []) {
  const [base, version] = url.split('?v=')
  const path = base.slice(('hm://' + uid + '/').length).split('/')
  return {
    type: 'document',
    id: {id: base, uid, path, version: version ?? null, latest: !version},
    document: {account: uid, path: '/' + path.join('/'), version: version ?? head, metadata, content},
  }
}
const embed = (link: string, view = 'Card') => ({
  block: {id: link.split('/').at(-1), type: 'Embed', link, attributes: {view}},
  children: [],
})
const prop = (type: string, details = {}) => ({value: {type: hm + type}, ...details})
const schema = (properties: object) => ({type: hm + 'struct', properties})
const envelope = (data: any) => Response.json(serialize(data))
function fixture() {
  const docs = new Map<string, any>(),
    blobs = new Map<string, any>(),
    raw = new Map<string, Uint8Array>()
  const calls: string[] = []
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input))
    expect(url.origin).toBe(server)
    if (url.pathname === '/api/Resource') {
      const id = url.searchParams.get('id')!
      calls.push(id)
      return docs.has(id) ? envelope(docs.get(id)) : new Response('unreadable', {status: 404})
    }
    if (url.pathname === '/api/GetCID') {
      const id = url.searchParams.get('cid')!
      calls.push(id)
      return blobs.has(id) ? envelope({value: blobs.get(id)}) : new Response(null, {status: 404})
    }
    const data = raw.get(url.pathname.slice('/ipfs/'.length))
    calls.push(url.pathname)
    return url.pathname.startsWith('/ipfs/') && data
      ? new Response(data, {headers: {'content-type': 'application/cbor'}})
      : new Response(null, {status: 404})
  }) as typeof fetch
  const publish = (value: any, binary = false) => {
    const bytes = encode(value),
      cid = cidOf(bytes, binary).toString()
    if (binary) raw.set(cid, bytes)
    else blobs.set(cid, JSON.parse(JSON.stringify(value))) // DAG-JSON CID link: {"/": "bafy…"}
    return 'ipfs://' + cid
  }
  return {docs, blobs, raw, calls, publish}
}

test('app own fields win within each section; embedded children are latest, outside cards pinned; schema documents and blobs are cached', async () => {
  const f = fixture(),
    schemaDoc = `hm://${uid}/types/options?v=${head}`
  const ref = f.publish({
    ...schema({enabled: prop('boolean', {required: true, description: 'Enable alerts', default: false})}),
    schema: CID.parse(head),
  })
  const keySchema = f.publish(schema({enabled: prop('string', {required: true, default: 'do-not-return-this'})}), true)
  f.docs.set(schemaDoc, doc(schemaDoc, {schemaDefinition: ref}))
  f.docs.set(
    host,
    doc(
      host,
      {
        type: hm + 'app',
        publicConfigSchema: schemaDoc,
        publicConfig: {enabled: false},
        privateConfig: {enabled: 'should-not-leave-host'},
      },
      [
        embed(pinned),
        embed(child + '?v=' + pin + '#intro', 'Content'),
        embed(tool),
        embed(tool + '/not-a-listing', 'Content'),
        embed(tool + '/excerpt#intro'),
        {block: {type: 'Paragraph'}, children: [embed(host + '/nested')]},
        embed(host + '/page'),
      ],
    ),
  )
  f.docs.set(
    child,
    doc(child, {
      name: 'Forecast',
      type: hm + 'tool',
      privateConfigSchema: keySchema,
      publicConfigSchema: f.publish(
        schema({enabled: prop('string'), hours: prop('integer', {required: true, default: 24})}),
      ),
      publicConfig: {hours: 24},
    }),
  )
  f.docs.set(pinned, doc(pinned, {type: hm + 'tool', publicConfigSchema: schemaDoc, privateConfigSchema: keySchema}))
  f.docs.set(host + '/page', doc(host + '/page', {type: hm + 'page'}))
  const d = await loadDeclarations(server, host)
  expect([d.kind, d.publicError, d.privateError]).toEqual(['app', '', ''])
  expect(d.publicFields).toEqual([
    {name: 'enabled', description: 'Enable alerts', provenance: 'For this app', type: 'boolean', required: true},
    {name: 'hours', description: '', provenance: 'For Forecast', type: 'integer', required: true},
  ])
  expect(d.privateFields).toEqual([
    {name: 'enabled', description: '', provenance: 'For Forecast; For units', type: 'string', required: true},
  ])
  expect(isMissingPublic(d.publicFields[0]!, d.document.metadata.publicConfig)).toBe(false)
  expect(isMissingPublic(d.publicFields[1]!, d.document.metadata.publicConfig)).toBe(true)
  expect(JSON.stringify(d)).not.toContain('should-not-leave-host')
  expect(JSON.stringify(d)).not.toContain('do-not-return-this')
  expect(f.calls.filter((c) => c === schemaDoc)).toHaveLength(1)
  expect(f.calls.filter((c) => c === keySchema.slice(7))).toHaveLength(1)
  expect(f.calls.filter((c) => c.startsWith('hm://'))).toEqual([host, child, host + '/page', pinned, schemaDoc])
})

test('agents have tool declarations only, and a citation with &l follows latest', async () => {
  const f = fixture()
  f.docs.set(host, doc(host, {type: hm + 'agent', publicConfigSchema: 'ignored'}, [embed(pinned + '&l')]))
  f.docs.set(tool, doc(tool, {type: hm + 'tool', publicConfigSchema: f.publish(schema({days: prop('integer')}))}))
  const d = await loadDeclarations(server, host)
  expect([d.kind, d.publicError, d.privateError, d.privateFields]).toEqual(['agent', '', '', []])
  expect(d.publicFields[0]).toMatchObject({name: 'days', provenance: 'For units', required: false})
  expect(f.calls).toContain(tool)
  expect(f.calls).not.toContain(pinned)
})

test('only a verified empty section is empty without error; unsupported is isolated by section', async () => {
  const f = fixture()
  for (const bad of [
    schema({foo: {value: {type: hm + 'integer', minimum: 1}}}),
    {type: hm + 'list'},
    schema({foo: prop('map')}),
    schema({prototype: prop('string')}),
  ]) {
    f.docs.set(
      host,
      doc(host, {
        type: hm + 'app',
        publicConfigSchema: f.publish(schema({})),
        privateConfigSchema: f.publish(bad, 'properties' in bad && Object.hasOwn(bad.properties, 'prototype')),
      }),
    )
    const d = await loadDeclarations(server, host)
    expect([d.publicError, d.publicFields, d.privateFields]).toEqual(['', [], []])
    expect(d.privateError, JSON.stringify(bad)).toContain('cannot be edited')
  }
})

test('only a latest canonical verified host may load; missing identity, redirects and mismatches are fixed errors', async () => {
  const f = fixture(),
    d = doc(host, {type: hm + 'app'})
  for (const id of [host + '?v=' + pin, host + '?l', host + '#block', host + '/', server + '/hm/' + uid + '/weather'])
    await expect(loadDeclarations(server, id)).rejects.toThrow('Could not verify the published settings host.')
  expect(f.calls).toHaveLength(0)
  for (const bad of [
    {...d, type: 'redirect'},
    {...d, id: {...d.id, id: tool}},
    ...[
      {path: undefined},
      {account: 'a different account'},
      {version: 'not a CID'},
      {metadata: {type: hm + 'tool'}},
    ].map((changes) => ({...d, document: {...d.document, ...changes}})),
  ]) {
    f.docs.set(host, bad)
    await expect(loadDeclarations(server, host)).rejects.toThrow('Could not verify the published settings host.')
  }
})

test('wrong tool pin blocks both sections; wrong schema revision or corrupt schema blob blocks that section only', async () => {
  const f = fixture(),
    r = f.publish(schema({key: prop('string')})),
    schemaId = `hm://${uid}/types/schema?v=${pin}`
  f.docs.set(host, doc(host, {type: hm + 'app', publicConfigSchema: schemaId}, [embed(pinned)]))
  f.docs.set(pinned, doc(tool, {type: hm + 'tool'}))
  let d = await loadDeclarations(server, host)
  expect(d.privateError).toBeTruthy()
  expect(d.publicError).toBeTruthy()
  f.docs.set(pinned, doc(pinned, {type: hm + 'tool'}))
  f.docs.set(schemaId, doc(schemaId, {schemaDefinition: r}))
  f.docs.get(schemaId).document.version = head
  d = await loadDeclarations(server, host)
  expect(d.publicError).toBeTruthy()
  expect(d.privateError).toBe('')
  f.docs.get(schemaId).document.version = pin
  f.blobs.set(r.slice(7), schema({impostor: prop('string')}))
  d = await loadDeclarations(server, host)
  expect(d.publicFields).toEqual([])
  expect(d.publicError).toBeTruthy()
  expect(d.privateError).toBe('')
})

test('incompatible tool declarations are not coerced; unreadable or excessive references do not masquerade as empty', async () => {
  const f = fixture()
  f.docs.set(host, doc(host, {type: hm + 'agent'}, [embed(child), embed(tool)]))
  for (const [url, type] of [
    [child, 'string'],
    [tool, 'boolean'],
  ])
    f.docs.set(url!, doc(url!, {type: hm + 'tool', publicConfigSchema: f.publish(schema({key: prop(type!)}))}))
  let d = await loadDeclarations(server, host)
  expect(d.publicError).toContain('cannot be edited')
  expect(d.publicFields).toEqual([])
  expect(d.privateError).toBe('')
  f.docs.delete(tool)
  d = await loadDeclarations(server, host)
  expect(d.publicError).toBeTruthy()
  expect(d.privateError).toBeTruthy()
  f.docs.get(host).document.content = Array.from({length: 33}, (_, i) => embed(host + '/tool-' + i))
  f.calls.length = 0
  d = await loadDeclarations(server, host)
  expect(d.publicError).toBeTruthy()
  expect(d.privateError).toBeTruthy()
  expect(f.calls).toEqual([host])
})

test('public parsing never converts invalid input to a different value; blank, zero, and false remain distinct', () => {
  const field = (type: ConfigField['type']): ConfigField => ({
    name: 'x',
    description: '',
    provenance: 'For this app',
    type,
    required: true,
  })
  expect(parseConfigValue(field('boolean'), 'false')).toBe(false)
  expect(parseConfigValue(field('integer'), '0')).toBe(0)
  expect(parseConfigValue(field('string'), '  units  ')).toBe('  units  ')
  expect(parseConfigValue(field('float'), '-1.2e2')).toBe(-120)
  expect(() => parseConfigValue({...field('string'), format: 'date'}, 'tomorrow')).toThrow()
  expect(parseConfigValue(field('integer'), '')).toBeNull()
  expect(isMissingPublic(field('integer'), {x: 0})).toBe(false)
  expect(isMissingPublic(field('boolean'), {x: false})).toBe(false)
  expect(isMissingPublic(field('string'), {x: ''})).toBe(true)
  for (const [t, text] of [
    ['boolean', 'yes'],
    ['integer', '1.2'],
    ['integer', '9007199254740993'],
    ['float', 'Infinity'],
    ['float', '0x1'],
    ['float', ' '],
  ] as const)
    expect(() => parseConfigValue(field(t), text)).toThrow('matching the declared type')
})
