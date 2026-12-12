import {expect, test} from 'bun:test'
import {readDraft, saveDraft, type DraftFileSystem} from '../draft-store'
import {loadDuplicateDraft} from '../duplicate-draft'

const account = 'z6MkSigner'
const other = 'z6mksigner'
// Deliberately differs from account only by case.
const root = 'app:/data/drafts'
const identityDir = (owner: string) => `${root}/${Buffer.from(owner).toString('hex')}`
const pathFor = (id: string, owner = account) => `${identityDir(owner)}/${id}.json`
const fsError = (code: string) => Object.assign(new Error(code), {code})

function storage() {
  const files = new Map<string, Uint8Array>()
  const directories = new Set(['app:/data'])
  const touched: string[] = []
  // A newly opened adapter has no per-call state, just access to the same disk.
  const open = (): DraftFileSystem => ({
    async mkdir(path) {
      touched.push(path)
      if (!directories.has(path.slice(0, path.lastIndexOf('/')))) throw fsError('ENOENT')
      if (directories.has(path)) throw fsError('EEXIST')
      directories.add(path)
    },
    async readFile(path) {
      touched.push(path)
      const bytes = files.get(path)
      if (!bytes) throw fsError('ENOENT')
      return bytes.slice().buffer
    },
    async atomicWriteFile(path, bytes) {
      touched.push(path)
      if (!directories.has(path.slice(0, path.lastIndexOf('/')))) throw fsError('ENOENT')
      files.set(path, bytes.slice())
    },
  })
  return {files, open, touched}
}

async function duplicate() {
  const source = {uid: 'z6MkSharedSpace', path: ['docs', 'original']}
  const shared = {bytes: new Uint8Array([0, 127, 255]), date: new Date('2026-12-12T00:00:00Z')}
  const version = 'displayed-revision'
  return loadDuplicateDraft('https://seed.example', account, source, version, async (_, key) => {
    if (key === 'ListCapabilities') return {capabilities: [{id: 'writer-capability', delegate: account, role: 'WRITER', path: '/docs'}]}
    expect(key).toBe('Resource')
    return {type: 'document', id: source, document: {
      account: source.uid, path: '/docs/original', version, visibility: 2,
      content: [{block: {id: 'a', text: 'Original', attributes: {shared}}, children: [{block: {id: 'b'}}]}],
      metadata: {name: 'Original', shared, properties: {missing: undefined, count: 3n, negZero: -0,
        nonFinite: [NaN, Infinity, -Infinity], literal: ['undefined']}},
    }}
  })
}

test('atomically saves and reopens the full duplicate payload across adapters', async () => {
  const store = storage()
  const payload = await duplicate()
  const id = await saveDraft(store.open(), account, payload)
  expect([...store.files.keys()]).toEqual([pathFor(id)])
  expect(store.touched).toEqual([root, identityDir(account), pathFor(id)])
  const reopened = await readDraft(store.open(), account, id)
  expect(reopened).toEqual(payload)
  expect(reopened.metadata.shared).toBe(reopened.content[0].block.attributes.shared)
  expect(reopened.metadata.properties.negZero).toBe(-0)
  expect(Object.keys(reopened.metadata.properties)).toContain('missing')
})

test('concurrent saves have distinct IDs; drafts cannot reopen under another identity', async () => {
  const store = storage()
  const payload = await duplicate()
  const [a, b, c] = await Promise.all([
    saveDraft(store.open(), account, payload),
    saveDraft(store.open(), account, {...payload, title: 'Another draft'}),
    saveDraft(store.open(), other, {...payload, signer: other}),
  ])
  expect(new Set([a, b, c]).size).toBe(3)
  expect((await readDraft(store.open(), account, a)).title).toBe(payload.title)
  expect((await readDraft(store.open(), account, b)).title).toBe('Another draft')
  expect((await readDraft(store.open(), other, c)).signer).toBe(other)
  await expect(readDraft(store.open(), other, a)).rejects.toThrow('ENOENT')
  store.files.set(pathFor(a, other), store.files.get(pathFor(a))!)
  await expect(readDraft(store.open(), other, a)).rejects.toThrow('Invalid saved draft')
})

test('rejects unsafe path inputs and a mismatched signer before touching storage', async () => {
  const store = storage()
  const fs = store.open()
  const payload = await duplicate()
  for (const unsafe of ['..', 'a/b', 'a\\b', '%2e%2e', '']) {
    await expect(saveDraft(fs, unsafe, payload)).rejects.toThrow('Invalid draft account')
    await expect(readDraft(fs, account, unsafe)).rejects.toThrow('Invalid local draft ID')
  }
  await expect(readDraft(fs, '../other', '00000000-0000-4000-8000-000000000000')).rejects.toThrow('Invalid draft account')
  await expect(saveDraft(fs, other, payload)).rejects.toThrow('Invalid draft payload')
  expect(store.touched).toEqual([])
})

test('fails closed on missing or invalid persisted data', async () => {
  const store = storage()
  const fs = store.open()
  const id = '00000000-0000-4000-8000-000000000000'
  await expect(readDraft(fs, account, id)).rejects.toThrow('ENOENT')
  const saved = await saveDraft(fs, account, await duplicate())
  for (const corrupt of ['{', JSON.stringify({version: 1, id: saved, payload: {signer: account}}),
    JSON.stringify({version: 2, id: saved, payload: {}})]) {
    store.files.set(pathFor(saved), new TextEncoder().encode(corrupt))
    await expect(readDraft(fs, account, saved)).rejects.toThrow('Invalid saved draft')
  }
})

test('does not return a draft ID if the atomic write fails', async () => {
  const store = storage()
  const fs = store.open()
  fs.atomicWriteFile = async () => { throw fsError('ENOSPC') }
  await expect(saveDraft(fs, account, await duplicate())).rejects.toThrow('ENOSPC')
  expect(store.files.size).toBe(0)
})
