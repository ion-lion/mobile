import {afterEach, expect, spyOn, test} from 'bun:test'
import type {Args, Storage, Store} from '../../../app.contract.d.ts'
import {discussionPanes} from '../sources'

const origin = 'https://listed.test'
const ref = 'site/doc'
const root = {id: 'writer/root', author: 'writer', targetAccount: 'site', targetPath: '/doc', content: [], createTime: 1}
const reply = {...root, id: 'writer/reply', threadRoot: root.id}
const initial = [root, reply, {...reply, id: 'writer/private', visibility: 'PRIVATE'},
  {...reply, id: 'writer/foreign', targetPath: '/other'}, {...root, id: 'writer/unrelated'}]
const json = (value: unknown) => Response.json({json: value})
const disconnected = (): never => { throw new TypeError('network connection lost') }
let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

function fixture() {
  const source = discussionPanes()
  let answer: (api: string) => Response | Promise<Response> = () => json({comments: initial})
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async input => answer(new URL(String(input)).pathname.slice(5)))
  const read = (args: Args<'discussPanes'>) => source(args, {} as Store, {} as Storage)
  return {
    list: () => read([['list'], 'list', origin, [ref], [], 0, '', '']),
    async open(epoch = 0, server = origin, listed = ref, id = root.id, parent = 'list') {
      const panes = await read([['list', 'thread'], 'thread', server, [], [id], epoch, parent, listed])
      return panes.find(p => p.visit === 'thread')!.threads[0]!
    },
    respond(fn: typeof answer) { answer = fn },
  }
}

test('disconnect opens only the listed public thread; a connected retry replaces it with live rows', async () => {
  const f = fixture()
  await f.list()
  f.respond(disconnected)
  const stale = await f.open()
  expect(stale).toMatchObject({offline: true, server: origin, ref, error: ''})
  expect(stale.comments.map(c => c.id)).toEqual([root.id, reply.id])
  expect(fetchSpy).toHaveBeenCalledTimes(4) // Initial listing plus fresh Resource, ListComments and metadata.
  f.respond(api => json(api === 'Resource' ? {type: 'comment', comment: root} : api === 'ListComments'
    ? {comments: [root]} : {metadata: {name: 'Fresh title'}}))
  const live = await f.open(1)
  expect(live).toMatchObject({offline: false, error: '', docTitle: 'Fresh title'})
  expect(live.comments.map(c => c.id)).toEqual([root.id])
})

for (const [name, api, answer] of [
  ['denied resource', 'Resource', () => new Response(null, {status: 403})],
  ['server error', 'Resource', () => new Response(null, {status: 503})],
  ['unreadable resource', 'Resource', () => new Response('not JSON')],
  ['missing resource', 'Resource', () => json({type: 'not-found'})],
  ['private resource', 'Resource', () => json({type: 'comment', comment: {...root, visibility: 'PRIVATE'}})],
  ['moved resource', 'Resource', () => json({type: 'comment', comment: {...root, targetPath: '/other'}})],
  ['different comment', 'Resource', () => json({type: 'comment', comment: {...root, id: 'writer/other'}})],
  ['denied list', 'ListComments', () => new Response(null, {status: 401})],
  ['application-level refusal', 'ListComments', () => json({error: 'forbidden'})],
  ['fresh list without the root', 'ListComments', () => json({comments: [reply]})],
  ['fresh private root', 'ListComments', () => json({comments: [{...root, visibility: 'PRIVATE'}]})],
  ['unavailable metadata envelope', 'ResourceMetadata', () => json({metadata: null})],
  ['denied metadata', 'ResourceMetadata', () => new Response(null, {status: 403})],
] as const) {
  test(`${name} wins over disconnection on retry and revokes the old display`, async () => {
    const f = fixture()
    await f.list()
    f.respond(disconnected)
    expect((await f.open()).offline).toBe(true)
    f.respond(key => key === api ? answer() : disconnected())
    const refused = await f.open(1)
    expect(refused).toMatchObject({offline: false, comments: []})
    expect(refused.error).not.toBe('')
    f.respond(disconnected)
    expect(await f.open(2)).toMatchObject({offline: false, comments: []})
  })
}

test('partial reads use the latest listing and do not restore removed replies', async () => {
  const f = fixture()
  await f.list()
  f.respond(api => api === 'ListComments' ? json({comments: [root]}) : disconnected())
  const page = await f.open()
  expect(page.offline).toBe(true)
  expect(page.comments.map(c => c.id)).toEqual([root.id])
  f.respond(disconnected)
  expect((await f.open(1)).comments.map(c => c.id)).toEqual([root.id])
})

test('a reachable resource updates the displayed root even if the list is disconnected', async () => {
  const f = fixture()
  await f.list()
  const content = [{block: {id: 'b', type: 'Paragraph', text: 'Updated root'}}]
  f.respond(api => api === 'Resource' ? json({type: 'comment', comment: {...root, content}}) : disconnected())
  const partial = await f.open()
  expect(partial.offline).toBe(true)
  expect(partial.comments[0]?.md).toBe('Updated root')
  f.respond(disconnected)
  expect((await f.open(1)).comments[0]?.md).toBe('Updated root')
})

for (const [name, server, target, id, parent] of [
  ['another origin', 'https://elsewhere.test', ref, root.id, 'list'],
  ['another target', origin, 'site/other', root.id, 'list'],
  ['unlisted thread', origin, ref, 'writer/missing', 'list'],
  ['nested reply', origin, ref, reply.id, 'list'],
  ['another parent visit', origin, ref, root.id, 'different'],
  ['direct route', origin, '', root.id, 'list'],
]) {
  test(`no fallback for ${name}`, async () => {
    const f = fixture()
    await f.list()
    f.respond(disconnected)
    expect(await f.open(0, server, target, id, parent)).toMatchObject({offline: false, comments: []})
  })
}

test('an unfinished list is neither joined nor used after the thread opens', async () => {
  const pending = Promise.withResolvers<Response>()
  const f = fixture()
  f.respond(() => pending.promise)
  const old = f.list()
  f.respond(disconnected)
  expect(await f.open()).toMatchObject({offline: false, comments: []})
  expect(fetchSpy).toHaveBeenCalledTimes(4)
  pending.resolve(json({comments: initial}))
  await old
  expect(await f.open(1)).toMatchObject({offline: false, comments: []})
})
