import {afterEach, expect, test} from 'bun:test'
import {cidFromBytes} from '../../crypto/blob'
import {decode} from '../../crypto/cbor'
import {keyPairFromPrivateKey} from '../../crypto/primitives'
import {saveKey, type SecretStore} from '../../identity/index'
import {readDraftSnapshot, toolEditSession} from '../tool-edit-session'

const previous = globalThis.fetch
afterEach(() => { globalThis.fetch = previous })
const owner = keyPairFromPrivateKey(new Uint8Array(32).fill(10))
const writer = keyPairFromPrivateKey(new Uint8Array(32).fill(11))
const head = (n: number) => cidFromBytes(Uint8Array.of(n)).toString()
const base = head(38)
const now = 1723456789000
const ref = `${owner.accountId}/app/tool`
const code = 'export default async (input: unknown) => input'
const input = {type: 'hm://hyper.media/struct', properties: {}, extension: {retained: true}}
const directory = 'bafybeicn7oky3oaxeega6pl4n6w6rmvwhdtik4pjw2fxbmvxczvidzz2uq'

function fixture(label: string) {
  const server = `https://${label}.invalid`
  const keys = new Map<string, string>()
  const store: SecretStore = {get: k => keys.get(k) ?? null, set: (k,v) => {keys.set(k,v)}, forget: k => {keys.delete(k)}}
  saveKey(store, owner, 'Owner', now)
  saveKey(store, writer, 'Writer', now)
  let disk: Uint8Array | undefined
  const fs = {fail: false, reads: 0,
    async readFile() {
      fs.reads++
      if (!disk) throw Object.assign(new Error('not found'), {code: 'ENOENT'})
      return disk
    },
    async atomicWriteFile(_path: string, data: Uint8Array) {
      if (fs.fail) throw new Error('disk full')
      disk = data
    },
  }
  const metadata = {type: 'hm://hyper.media/tool', name: 'Original', summary: 'Description', code: `ipfs://${directory}`, inputSchema: `ipfs://${head(40)}`}
  const state = {allowed: true, posts: 0, leaves: ['index.ts'], uploaded: '', version: base, metadata: {...metadata}}
  const changes = [{id: base, deps: [] as string[], createTime: new Date(now).toISOString()}]
  function apply(next: string, meta: Partial<typeof metadata> = {}) {
    changes.push({id: next, deps: [state.version], createTime: new Date(now + changes.length).toISOString()})
    state.version = next
    Object.assign(state.metadata, meta)
  }
  globalThis.fetch = (async (req: unknown, init?: RequestInit) => {
    const url = new URL(String(req))
    expect(url.origin).toBe(server)
    switch (url.pathname) {
      case `/ipfs/${directory}/index.ts`: return new Response(code)
      case `/ipfs/${directory}.dagjson`: return Response.json({Links: state.leaves.map(Name => ({Name}))})
      case '/api/Resource': {
        const id = url.searchParams.get('id')
        const historical = id === `hm://${ref}?v=${base}`
        expect(id === `hm://${ref}` || historical).toBe(true)
        return Response.json({type: 'document', document: {account: owner.accountId, path: '/app/tool', genesis: base, version: historical ? base : state.version, generationInfo: {generation: '2'}, visibility: 'PUBLIC', metadata: historical ? metadata : state.metadata}})
      }
      case '/api/GetCID': return Response.json({value: input})
      case '/api/ListChanges': return Response.json({latestVersion: state.version, changes})
      case '/api/ListCapabilities': return Response.json({capabilities: state.allowed ? [{account: owner.accountId, path: '/app', role: 'WRITER', delegate: writer.accountId, id: head(39)}] : []})
      case '/api/PublishBlobs': {
        const receipt = JSON.parse(new TextDecoder().decode(disk))[0].receipt
        const blobs = decode<{blobs: {data: Uint8Array}[]}>(init!.body as Uint8Array).blobs
        state.uploaded = String(decode<{heads: unknown[]}>(blobs.at(-1)!.data).heads[0])
        expect(receipt).toMatchObject({signerUid: writer.accountId, version: state.uploaded})
        state.posts++
        throw new Error('Lost response')
      }
      default: throw new Error(`Unexpected ${url.pathname}`)
    }
  }) as typeof fetch
  const act = (op: string, field = '', value = '', options: {account?: string; version?: string; live?: boolean; owner?: string} = {}) =>
    toolEditSession([options.owner ?? 'route', server, ref, options.version ?? base, options.live ?? true, options.account ?? writer.accountId, op, field, value, now], store, {fs})
  const snap = (revision: string, account = writer.accountId) => readDraftSnapshot(server, ref, base, account, revision, store, {fs})
  return {fs, state, act, apply, snap}
}

test('orders edits and keeps invalid raw text while blocking Run and Publish', async () => {
  const f = fixture('invalid-draft')
  expect(await f.act('load')).toMatchObject({editable: true, dirty: false, signer: writer.accountId, source: code})
  const [, second] = await Promise.all([f.act('edit', 'source', '/* export default 1 */\nconst x = "export default 1"'), f.act('edit', 'outputSchema', '{')])
  expect(second.outputSchema).toBe('{')
  expect((await f.act('load', '', '', {owner: 'reopen'})).outputSchema).toBe('{')
  await expect(f.snap(second.revision)).rejects.toThrow('Output schema')
  expect((await f.act('publish')).error).toContain('Output schema')
  await f.act('edit', 'outputSchema', '')
  expect((await f.act('publish')).error).toContain('index.ts')
  expect(f.state.posts).toBe(0)
})

test('failed saves stay visible only to that writer; retry creates an immutable, revision-bound snapshot', async () => {
  const f = fixture('local-privacy')
  f.fs.fail = true
  expect(await f.act('edit', 'description', 'private local text')).toMatchObject({dirty: true, description: 'private local text', revision: ''})
  f.state.allowed = false
  const reads = f.fs.reads
  expect(await f.act('load')).toMatchObject({editable: false, description: '', revision: ''})
  expect(await f.act('load', '', '', {live: false})).toMatchObject({editable: false, description: ''})
  expect(f.fs.reads).toBe(reads)
  expect(await f.act('load', '', '', {account: owner.accountId})).toMatchObject({editable: true, dirty: false, description: 'Description'})
  f.state.allowed = true
  f.fs.fail = false
  const retried = await f.act('retry')
  expect(retried).toMatchObject({dirty: true, description: 'private local text', error: ''})
  const snapshot = await f.snap(retried.revision)
  expect(snapshot.source).toBe(code)
  expect(snapshot.inputSchema).toEqual(input)
  expect(Object.isFrozen(snapshot.inputSchema!.extension)).toBe(true)
  await expect(f.snap(retried.revision, owner.accountId)).rejects.toThrow()
  await f.act('edit', 'description', 'a newer edit')
  await expect(f.snap(retried.revision)).rejects.toThrow('changed')
})

test('validates config names and blocks rewriting folders with sibling source files', async () => {
  const f = fixture('config-guard')
  const config = (name: string) => JSON.stringify({type: 'hm://hyper.media/struct', properties: {[name]: {type: 'hm://hyper.media/string'}}})
  await f.act('edit', 'publicConfigSchema', config('1bad'))
  expect((await f.act('publish')).error).toContain('not starting with a digit')
  await f.act('edit', 'publicConfigSchema', config('same'))
  await f.act('edit', 'privateConfigSchema', config('same'))
  expect((await f.act('publish')).error).toContain('different names')
  await f.act('edit', 'privateConfigSchema', config('other'))
  await f.act('edit', 'source', 'const run = () => 42; export {run as default}')
  f.state.leaves.push('other.ts')
  expect((await f.act('publish')).error).toContain('additional files')
  expect(f.state.posts).toBe(0)
})

test('stale edits require explicit rebase, preserve newer untouched fields and discard without a write', async () => {
  const f = fixture('reconcile')
  await f.act('edit', 'name', 'Draft name')
  const version = head(45)
  f.apply(version, {summary: 'Newer description'})
  expect(await f.act('publish')).toMatchObject({conflict: true, dirty: true, name: 'Draft name', description: 'Description'})
  expect((await f.act('reconcile')).error).toContain('Review the current version')
  expect(await f.act('reconcile', '', version)).toMatchObject({conflict: false, dirty: true, name: 'Draft name', description: 'Newer description'})
  expect(await f.act('discard')).toMatchObject({dirty: false, name: 'Original', description: 'Newer description'})
  expect(f.state.posts).toBe(0)
})

test('persists a receipt before one signed upload, then checks exact ancestry without resending', async () => {
  const f = fixture('uncertain')
  await f.act('edit', 'name', 'Published name')
  expect(await f.act('publish')).toMatchObject({dirty: true, uncertain: true, published: false, revision: ''})
  expect(await f.act('retry')).toMatchObject({uncertain: true, dirty: true})
  expect(await f.act('discard')).toMatchObject({uncertain: true, dirty: true})
  expect(await f.act('publish')).toMatchObject({uncertain: true, dirty: true})
  expect(f.state.posts).toBe(1)
  f.apply(f.state.uploaded, {name: 'Published name'})
  f.apply(head(46), {summary: 'Later version'})
  expect(await f.act('reconcile')).toMatchObject({published: true, dirty: false, uncertain: false, name: 'Published name', description: 'Later version'})
  expect(f.state.posts).toBe(1)
})
