import {afterEach, expect, spyOn, test} from 'bun:test'
import type {Args, Storage, Store} from '../../../app.contract.d.ts'
import {discussionPanes, sources} from '../sources'

const server = 'https://discussion-fixture.test'
const ref = 'fixture/doc'
const root = {id: 'fixture/root', author: 'fixture', targetAccount: 'fixture', targetPath: '/doc', content: [], createTime: 1}
const listing = (comments: unknown[]) => Response.json({json: {comments}})
let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

// No storage is required for reads; a rejected post must not read the signing key.
const store = {get() { throw new Error('Unexpected signing-key access') }} as unknown as Store
const storage = {} as Storage
const readSource = () => {
  const source = discussionPanes()
  return (mounted: string[], visit: string, epoch = 0, origin = server) => {
    const args: Args<'discussPanes'> = [mounted, visit, origin, visit ? [ref] : [], [], epoch, '', '']
    return source(args, store, storage)
  }
}

test('a new visit to the same ref and gateway does not join an older pending listing', async () => {
  const first = Promise.withResolvers<Response>()
  let calls = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => ++calls === 1 ? first.promise : listing([root]))
  const read = readSource()
  const old = read(['doc:1'], 'doc:1')
  const next = read(['doc:2'], 'doc:2')
  expect(calls).toBe(2)
  expect(await next).toMatchObject([{visit: 'doc:2', lists: [{count: 1}]}])
  first.resolve(listing([]))
  expect(await old).toMatchObject([{visit: 'doc:2', lists: [{count: 1}]}])
  expect(await read(['doc:2'], 'doc:2')).toMatchObject([{visit: 'doc:2', lists: [{count: 1}]}])
  expect(calls).toBe(2)
})

test('covered panes retain their own view while a late refresh cannot replace it', async () => {
  const refresh = Promise.withResolvers<Response>()
  let calls = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => {
    switch (++calls) {
      case 2: return refresh.promise
      case 3: return listing([])
      default: return listing([root])
    }
  })
  const read = readSource()
  await read(['one'], 'one')
  const oldRefresh = read(['one'], 'one', 1)
  const both = [{visit: 'one', lists: [{count: 1}]}, {visit: 'two', lists: [{count: 0}]}]
  expect(await read(['one', 'two'], 'two', 1, 'https://other-discussion-fixture.test')).toMatchObject(both)
  refresh.resolve(listing([root, {...root, id: 'fixture/old'}]))
  expect(await oldRefresh).toMatchObject(both)
  expect(await read(['one'], 'one', 2)).toMatchObject([{visit: 'one', lists: [{count: 1}]}])
  expect(calls).toBe(4)
})

test('a read-only context refuses a post before looking up a key or making requests', async () => {
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('Unexpected request') })
  const reply = await sources.discussPost!([server, 'https://other-discussion-fixture.test', 'fixture', ref, root.id, 'Draft', 1], store, storage)
  expect(reply).toEqual({ok: false, error: 'This discussion is read-only on this gateway.', value: ''})
  expect(fetchSpy).not.toHaveBeenCalled()
})
