import {CREATION_DRAFT_FILE, discardCreationDraft, keepCreationDraftWithImages, listCreationDrafts} from '../creation-drafts'
import {expect, test} from 'bun:test'
import {keepCreationImage, uploadCreationImage} from '../creation-images'

const path = 'app:/tmp/picked/fixture.png'
const image = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 2, 1, 0)
const cid = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
function fixture(bytes = image, size = bytes.length) {
  const writes = new Map<string, Uint8Array>()
  return {writes, fs: {mkdir: async () => {}, stat: async () => ({size}), readFile: async () => bytes,
    atomicWriteFile: async (path: string, data: Uint8Array) => { writes.set(path, data) }}}
}

test('keeps image bytes in app data, not under the picker temporary path', async () => {
  const {fs, writes} = fixture()
  const saved = await keepCreationImage(fs, path, 'draft|1', 'icon')
  expect(saved).toMatch(/^app:\/data\/creation-images\/draft%7C1-icon-[\da-f-]+$/)
  expect(writes.get(saved!)).toEqual(image)
  expect(await keepCreationImage(fs, '', 'draft|1', 'cover')).toBeNull()
})

test('publishes exactly the chosen bytes in a multipart Seed upload', async () => {
  const {fs} = fixture()
  const url = await uploadCreationImage(fs, 'http://127.0.0.1:4790', path, async (url, init) => {
    expect(url).toBe('http://127.0.0.1:4790/ipfs/file-upload')
    expect(init.redirect).toBe('error')
    const data = await new Response(init.body, {headers: init.headers}).formData()
    const file = data.get('file') as File
    expect(file.type).toBe('image/png')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(image)
    return new Response(cid, {status: 201})
  })
  expect(url).toBe(`ipfs://${cid}`)
})

test('rejects unrecognized, oversized and out-of-scope files before contacting a server', async () => {
  const post = async () => { throw new Error('unexpected upload') }
  await expect(uploadCreationImage(fixture(Uint8Array.of(1, 2, 3)).fs, 'https://example.org', path, post)).rejects.toThrow('Choose a JPEG')
  await expect(uploadCreationImage(fixture(image, 9 * 1024 * 1024).fs, 'https://example.org', path, post)).rejects.toThrow('smaller than 8 MB')
  await expect(uploadCreationImage(fixture().fs, 'https://example.org', 'app:/data/private-key', post)).rejects.toThrow('Choose the image again')
})


test('re-keeping a draft deletes superseded photos and discard removes only its retained files', async () => {
  const files = new Map([[path, image]])
  let failWrite = false
  const fs = {
    mkdir: async () => {},
    stat: async (key: string) => ({size: files.get(key)!.length}),
    readFile: async (key: string) => {
      const bytes = files.get(key)
      if (!bytes) throw Object.assign(new Error('missing'), {code: 'ENOENT'})
      return bytes
    },
    atomicWriteFile: async (key: string, bytes: Uint8Array) => {
      if (failWrite && key === CREATION_DRAFT_FILE) throw new Error('disk full')
      files.set(key, bytes)
    },
    rm: async (key: string) => { files.delete(key) },
  }
  const draft = {id: 'one', signer: 'z123', server: 'https://example.test', parent: {account: 'z123', path: ['parent']},
    kind: 'document' as const, title: 'Trip', summary: 'Notes', manualSegment: 'next-trip', icon: path, cover: path, updatedAtMs: 1}
  const getDraft = async () => (await listCreationDrafts(fs, draft.signer)).items[0]!.draft
  await keepCreationDraftWithImages(fs, draft.signer, draft)
  const first = await getDraft()
  const before = [...files.keys()]
  failWrite = true
  await expect(keepCreationDraftWithImages(fs, draft.signer, {...draft, icon: path, cover: first.cover})).rejects.toThrow('disk full')
  expect(await getDraft()).toEqual(first)
  expect([...files.keys()]).toEqual(before)
  failWrite = false
  await keepCreationDraftWithImages(fs, draft.signer, {...first, icon: null})
  expect(files.has(first.icon!)).toBe(false)
  expect(files.has(first.cover!)).toBe(true)
  await discardCreationDraft(fs, 'z456', first.id)
  expect(files.has(first.cover!)).toBe(true)
  await discardCreationDraft(fs, draft.signer, first.id)
  expect(files.has(first.cover!)).toBe(false)
  expect(files.has(path)).toBe(true)
  expect((await listCreationDrafts(fs, draft.signer)).items).toEqual([])
})
