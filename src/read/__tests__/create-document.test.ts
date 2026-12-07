import {expect, test} from 'bun:test'
import {checkChildAddress, childAddress, childDestination, childSlug, collectionQueryBlock} from '../create-document'
import {discardCreationDraft, keepCreationDraft, listCreationDrafts, type CreationDraft, type DraftFiles} from '../creation-drafts'

const parent = {account: 'z6MkParent', path: ['notes']}
const signer = 'z6MkSigner'
const other = 'z6MkSecond'
const draft: CreationDraft = {
  id: 'one', signer, parent, server: 'https://example.com', kind: 'collection', title: 'Café — trip',
  summary: 'Keep exactly this', icon: 'app:/data/icon', cover: 'app:/data/cover', manualSegment: 'my-trip', updatedAtMs: 1,
}

function storage(initial?: string) {
  let data = initial === undefined ? undefined : new TextEncoder().encode(initial)
  return {
    async readFile() {
      await Promise.resolve()
      if (data === undefined) throw Object.assign(new Error('Not found'), {code: 'ENOENT'})
      return data
    },
    async atomicWriteFile(_path: string, bytes: Uint8Array) { data = bytes },
    contents() { return data && new TextDecoder().decode(data) },
  } satisfies DraftFiles & {contents(): string | undefined}
}

test('generated slugs match desktop normalization; manual input is never silently rewritten', () => {
  expect(childSlug('  --Café — trip! _ ')).toBe('cafe-trip')
  expect(childAddress(childDestination(parent, 'New title', 'my-trip')!)).toBe('hm://z6MkParent/notes/my-trip')
  for (const bad of ['', 'A B', '_start', 'one/two', '..', '%2fa']) expect(childDestination(parent, 'Title', bad)).toBeNull()
  expect(childDestination({...parent, path: []}, 'API', null)).toBeNull()
  expect(childDestination(parent, 'API', null)?.path).toEqual(['notes', 'api'])
})

test('only an exact, explicit not-found reply counts as free', async () => {
  const target = childDestination(parent, 'Title', null)!
  const id = {uid: target.account, path: target.path}
  const server = 'https://example.com'
  expect(await checkChildAddress(server, target, async (...args) => {
    expect(args).toEqual([server, 'Resource', {id: 'hm://z6MkParent/notes/title'}])
    return {type: 'not-found', id}
  })).toEqual({candidate: 'hm://z6MkParent/notes/title', status: 'free'})
  for (const type of ['document', 'redirect', 'tombstone']) {
    expect((await checkChildAddress(server, target, async () => ({type, id}))).status).toBe('taken')
  }
  await expect(checkChildAddress(server, target, async () => ({type: 'not-found', id: {...id, path: ['stale']}}))).rejects.toThrow()
  await expect(checkChildAddress(server, target, async () => ({type: 'error', id}))).rejects.toThrow()
  await expect(checkChildAddress(server, target, async () => { throw new Error('Offline') })).rejects.toThrow('Offline')
})

test('collection is a top-level Query listing direct children of its final destination', () => {
  expect(collectionQueryBlock('abcd1234', childDestination(parent, 'Title', null)!)).toEqual({
    id: 'abcd1234', type: 'Query', attributes: {
      style: 'Table', columnCount: 3, banner: false,
      query: {includes: [{space: parent.account, path: 'notes/title', mode: 'Children'}], sort: [{term: 'updated', reverse: true}]},
    },
  })
})

test('identity list can round-trip drafts and concurrent saves or discards do not affect another identity', async () => {
  const fs = storage()
  await Promise.all([
    keepCreationDraft(fs, signer, draft),
    keepCreationDraft(fs, signer, {...draft, id: 'two', title: '', manualSegment: null, updatedAtMs: 2}),
    keepCreationDraft(fs, other, {...draft, signer: other}),
  ])
  const {items, incomplete} = await listCreationDrafts(fs, signer)
  expect(incomplete).toBe(false)
  expect(items.map(({title, address}) => [title, address])).toEqual([
    ['Untitled document', ''], ['Café — trip', 'hm://z6MkParent/notes/my-trip'],
  ])
  expect(items[1]!.draft).toEqual(draft)
  expect(() => keepCreationDraft(fs, other, draft)).toThrow('another identity')
  await discardCreationDraft(fs, signer, draft.id)
  expect((await listCreationDrafts(fs, signer)).items.map(({draft}) => draft.id)).toEqual(['two'])
  expect((await listCreationDrafts(fs, other)).items[0]!.draft.signer).toBe(other)
})

test('corrupt file is not reset, partial rows survive edits, and failed saves can be retried', async () => {
  const malformed = storage('{')
  await expect(keepCreationDraft(malformed, signer, draft)).rejects.toThrow()
  expect(malformed.contents()).toBe('{')
  const fs = storage(JSON.stringify([{signer, id: 'broken'}, {signer: other, id: 'broken'}]))
  const failing = {...fs, async atomicWriteFile() { throw new Error('Disk full') }}
  await expect(keepCreationDraft(failing, signer, draft)).rejects.toThrow('Disk full')
  await keepCreationDraft(fs, signer, draft)
  expect((await listCreationDrafts(fs, signer)).incomplete).toBe(true)
  expect(JSON.parse(fs.contents()!).slice(0, 2)).toEqual([{signer, id: 'broken'}, {signer: other, id: 'broken'}])
})
