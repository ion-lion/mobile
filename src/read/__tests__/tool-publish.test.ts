import {decode as decodeSchema} from '@ipld/dag-cbor'
import {afterEach, expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {cidFromBytes, verifyBlob} from '../../crypto/blob'
import {decode} from '../../crypto/cbor'
import {keyPairFromPrivateKey, principalFromEd25519, wireTimestamp} from '../../crypto/primitives'
import {saveKey, type SecretStore} from '../../identity/index'
import {
  checkToolPublication,
  checkToolWriteAccess,
  publishToolDefinition,
  type ToolPublishReceipt,
} from '../tool-publish'

const fetchBefore = globalThis.fetch
afterEach(() => {
  globalThis.fetch = fetchBefore
})
const owner = keyPairFromPrivateKey(new Uint8Array(32).fill(1))
const writer = keyPairFromPrivateKey(new Uint8Array(32).fill(2))
const type = 'hm://hyper.media/tool'
const path = '/app/tool'
const toolId = `hm://${owner.accountId}${path}`
const head = (n: number) => cidFromBytes(Uint8Array.of(n)).toString()
const genesis = head(1)
const grant = head(2)
const now = 1712345999000
const source = 'export default async function (input) {\n  return {}\n}\n'
const dir = 'bafybeicn7oky3oaxeega6pl4n6w6rmvwhdtik4pjw2fxbmvxczvidzz2uq'
const leaf = 'bafkreieg32qec3ajsorhe4xhyatx6pxhjvqa7at5jsmwvp5xti2mekhoj4'
const baseEdit = {baseVersion: genesis, edits: {name: 'New name'}}

function fixture(name: string) {
  const keys = new Map<string, string>()
  const store: SecretStore = {
    get: (k) => keys.get(k) ?? null,
    set: (k, v) => {
      keys.set(k, v)
    },
    forget: (k) => {
      keys.delete(k)
    },
  }
  saveKey(store, owner, 'owner', now)
  saveKey(store, writer, 'writer', now)
  const target = {server: `https://${name}.invalid`, toolId, signerUid: writer.accountId}
  const doc = {
    account: owner.accountId,
    path,
    version: genesis,
    genesis,
    visibility: 'PUBLIC',
    generationInfo: {generation: '42'},
    metadata: {type, name: 'Old name', outputSchema: `ipfs://${head(6)}`, other: {untouched: true}},
    content: [{block: {id: 'body', text: 'Keep me'}}],
  }
  const changes = [{id: genesis, deps: [] as string[], createTime: new Date(now).toISOString()}]
  const cap = {account: owner.accountId, path: '/app', role: 'WRITER', delegate: writer.accountId, id: grant}
  const caps = [cap]
  const calls: string[] = []
  let batch: {cid?: string; data: Uint8Array}[] = []
  const state = {
    mode: 'success' as 'success' | 'lost' | 'unindexed',
    resource: () => ({type: 'document', document: doc}) as unknown,
    apply(version: string, deps: string[]) {
      changes.push({id: version, deps, createTime: new Date(now + 1).toISOString()})
      doc.version = version
    },
  }
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    const key = url.pathname.slice('/api/'.length)
    expect(url.origin).toBe(target.server)
    calls.push(key)
    if (key === 'Resource') {
      expect(url.searchParams.get('id')).toBe(toolId)
      return Response.json({json: state.resource()})
    }
    if (key === 'ListChanges' || key === 'ListCapabilities') {
      expect(url.searchParams.get('targetId')).toBe(toolId)
      return Response.json({json: key === 'ListChanges' ? {latestVersion: doc.version, changes} : {capabilities: caps}})
    }
    expect(key).toBe('PublishBlobs')
    expect(init?.method).toBe('POST')
    batch = decode<{blobs: typeof batch}>(init?.body as Uint8Array).blobs
    const ref = decode<any>(batch.at(-1)!.data)
    const change = decode<any>(batch.at(-2)!.data)
    if (state.mode !== 'unindexed') state.apply(String(ref.heads[0]), change.deps.map(String))
    if (state.mode === 'lost') throw new Error('reply lost after write')
    return Response.json({ok: true})
  }) as typeof fetch
  return {
    store,
    target,
    cap,
    caps,
    calls,
    doc,
    changes,
    state,
    batch: () => batch,
    posts: () => calls.filter((c) => c === 'PublishBlobs').length,
  }
}

test('publishes only edited attributes, with desktop-compatible schema and code blocks and signed existing history', async () => {
  const f = fixture('wire')
  await checkToolWriteAccess(f.target, f.store)
  const schema = {type: 'object', unsupported: {nested: [1, true, {'/': genesis}]}}
  const known = await publishToolDefinition(
    f.target,
    {
      baseVersion: genesis,
      edits: {
        name: 'New name',
        description: 'Résumé “literal”',
        inputSchema: schema,
        outputSchema: null,
        publicConfigSchema: {type: 'object', properties: {A: {type: 'string'}}},
        privateConfigSchema: {type: 'object', properties: {B: {type: 'string'}}},
        source,
      },
    },
    f.store,
    now,
  )
  expect(known.kind).toBe('published')
  expect(f.posts()).toBe(1)
  expect(f.calls.filter((c) => c === 'ListCapabilities')).toHaveLength(2)
  const [input, pub, priv, file, folder, signedChange, signedRef] = f.batch()
  const actualSchema = decodeSchema(input!.data) as any
  expect(actualSchema.unsupported.nested.map((v: unknown) => CID.asCID(v)?.toString() ?? v)).toEqual([1, true, genesis])
  expect(input!.cid).toBe(cidFromBytes(input!.data).toString())
  expect(file!.cid).toBe(leaf)
  expect(new TextDecoder().decode(file!.data)).toBe(source)
  expect(folder!.cid).toBe(dir) // desktop Uint8Array importer vector
  const change = decode<any>(signedChange!.data)
  const ref = decode<any>(signedRef!.data)
  expect(verifyBlob(signedChange!.data)).toBe(true)
  expect(verifyBlob(signedRef!.data)).toBe(true)
  expect(change.signer).toEqual(principalFromEd25519(writer.publicKey))
  expect(ref.signer).toEqual(change.signer)
  expect(ref.space).toEqual(principalFromEd25519(owner.publicKey))
  expect(ref.path).toBe(path)
  expect(String(ref.capability)).toBe(grant)
  expect(String(ref.genesisBlob)).toBe(genesis)
  expect(ref.generation).toBe(42)
  expect(ref.heads.map(String)).toEqual([signedChange!.cid])
  expect(change.deps.map(String)).toEqual([genesis])
  expect(String(change.genesis)).toBe(genesis)
  expect(change.depth).toBe(1)
  expect(String(change.ts)).toBe(String(wireTimestamp(now + 1)))
  expect(change.body.ops).toEqual([
    {
      type: 'SetAttributes',
      attrs: [
        {key: ['name'], value: 'New name'},
        {key: ['summary'], value: 'Résumé “literal”'},
        {key: ['inputSchema'], value: `ipfs://${input!.cid}`},
        {key: ['outputSchema'], value: null},
        {key: ['publicConfigSchema'], value: `ipfs://${pub!.cid}`},
        {key: ['privateConfigSchema'], value: `ipfs://${priv!.cid}`},
        {key: ['code'], value: `ipfs://${dir}`},
      ],
    },
  ])
})

test('fails closed for wrong path, nonrecursive parent, reader, missing identity, pinned and redirected pages', async () => {
  const f = fixture('access')
  for (const cap of [
    {...f.cap, path: '/ap'},
    {...f.cap, isExact: true},
    {...f.cap, noRecursive: true},
    {...f.cap, role: 'READER'},
    {...f.cap, account: writer.accountId},
    {...f.cap, id: 'not-a-cid'},
  ]) {
    f.caps.splice(0, 1, cap)
    await expect(checkToolWriteAccess(f.target, f.store)).rejects.toThrow('writer access')
  }
  f.caps.splice(0, 1, {...f.cap, path, noRecursive: true})
  await expect(checkToolWriteAccess(f.target, f.store)).resolves.toBeUndefined()
  await expect(checkToolWriteAccess({...f.target, pinned: true}, f.store)).rejects.toThrow('live tool')
  await expect(checkToolWriteAccess({...f.target, toolId: `${toolId}?v=${genesis}`}, f.store)).rejects.toThrow(
    'live tool',
  )
  await expect(checkToolWriteAccess({...f.target, signerUid: 'missing'}, f.store)).rejects.toThrow('not on this device')
  f.state.resource = () => ({type: 'redirect', document: f.doc})
  await expect(checkToolWriteAccess({...f.target, signerUid: owner.accountId}, f.store)).rejects.toThrow(
    'could not be verified',
  )
  expect(f.posts()).toBe(0)
})

test('rechecks a removed grant at commit without attempting a POST', async () => {
  const f = fixture('revoked')
  await checkToolWriteAccess(f.target, f.store)
  f.caps.length = 0
  await expect(publishToolDefinition(f.target, baseEdit, f.store, now)).rejects.toThrow('writer access')
  expect(f.posts()).toBe(0)
})

test('does not sign or send if the live version changes after history was read', async () => {
  const f = fixture('stale')
  const resource = f.state.resource
  let reads = 0
  f.state.resource = () => {
    if (++reads === 2) f.state.apply(head(3), [genesis])
    return resource()
  }
  expect(await publishToolDefinition(f.target, baseEdit, f.store, now)).toEqual({kind: 'stale', latestVersion: head(3)})
  expect(f.posts()).toBe(0)
})

test('compares multihead versions independent of order and signs over both heads', async () => {
  const f = fixture('multiple')
  f.state.apply(head(7), [genesis])
  f.state.apply(head(8), [genesis])
  f.doc.version = `${head(8)}.${head(7)}`
  const result = await publishToolDefinition(
    f.target,
    {...baseEdit, baseVersion: `${head(7)}.${head(8)}`},
    f.store,
    now,
  )
  expect(result.kind).toBe('published')
  const change = decode<any>(f.batch().at(-2)!.data)
  expect(new Set(change.deps.map(String))).toEqual(new Set([head(7), head(8)]))
  expect(change.depth).toBe(2)
})

test('owner needs no delegated grant, and no-op does not publish', async () => {
  const f = fixture('noop')
  const result = await publishToolDefinition(
    {...f.target, signerUid: owner.accountId},
    {baseVersion: genesis, edits: {name: 'Old name'}},
    f.store,
    now,
  )
  expect(result).toEqual({kind: 'unchanged', version: genesis})
  expect(f.calls).not.toContain('ListCapabilities')
  expect(f.posts()).toBe(0)
})

test('lost reply still confirms the exact signed change without resending', async () => {
  const f = fixture('lost')
  f.state.mode = 'lost'
  const result = await publishToolDefinition(f.target, baseEdit, f.store, now)
  expect(result).toEqual({kind: 'published', version: f.doc.version})
  expect(f.posts()).toBe(1)
})

test('an unindexed upload stays pending: later check finds the signed change under a newer tip, not a matching title', async () => {
  const f = fixture('pending')
  f.state.mode = 'unindexed'
  let saved: ToolPublishReceipt | undefined
  const result = await publishToolDefinition(f.target, baseEdit, f.store, now, async (receipt) => {
    expect(f.posts()).toBe(0)
    saved = receipt
  })
  expect(result).toEqual({kind: 'uncertain', receipt: saved})
  expect(await publishToolDefinition(f.target, baseEdit, f.store, now + 10)).toEqual(result)
  f.doc.metadata.name = baseEdit.edits.name
  f.state.apply(head(4), [genesis])
  expect(await checkToolPublication(saved!)).toEqual(result)
  f.state.apply(saved!.version, [genesis])
  f.state.apply(head(5), [head(4), saved!.version])
  expect(await checkToolPublication(saved!)).toEqual({kind: 'published', version: saved!.version})
  expect(f.posts()).toBe(1)
})

test('a new live head after signing but before upload still prevents the write', async () => {
  const f = fixture('stale-after-signing')
  const resource = f.state.resource
  let reads = 0
  f.state.resource = () => {
    if (++reads === 3) f.state.apply(head(3), [genesis])
    return resource()
  }
  expect(await publishToolDefinition(f.target, baseEdit, f.store, now)).toEqual({kind: 'stale', latestVersion: head(3)})
  expect(f.posts()).toBe(0)
})

test('concurrent publish cannot send a second version, and failed receipt storage prevents any upload', async () => {
  const f = fixture('concurrent')
  let entered!: () => void
  let finish!: () => void
  const pause = new Promise<void>((resolve) => {
    finish = resolve
  })
  const ready = new Promise<void>((resolve) => {
    entered = resolve
  })
  const first = publishToolDefinition(f.target, baseEdit, f.store, now, async () => {
    entered()
    await pause
    throw new Error('Receipt storage failed')
  })
  await ready
  await expect(publishToolDefinition(f.target, baseEdit, f.store, now + 1)).rejects.toThrow('already in progress')
  finish()
  await expect(first).rejects.toThrow('Receipt storage failed')
  expect(f.posts()).toBe(0)
  expect((await publishToolDefinition(f.target, baseEdit, f.store, now + 2)).kind).toBe('published')
  expect(f.posts()).toBe(1)
})
