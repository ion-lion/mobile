import {expect, test} from 'bun:test'
import {decode} from '../../crypto/cbor'
import {explorePassageRuns, loadExploreResults} from '../explore'
import {addressRouteOfRef} from '../ids'

const server = 'https://reader.example'
const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const other = 'z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK'
const root = `hm://${uid}`
const version = 'bafyreic34g6y6gu4bwr7petyiwqt3byl5gcf3jv5fn6ycpygpcz5npfzju'
const commentId = `${uid}/z6GjdLNk32CLsN`

type Request = {endpoint: string; params: Record<string, any>}
async function withReader(handle: (request: Request) => object | Response, run: (calls: Request[]) => Promise<void>) {
  const original = globalThis.fetch
  const calls: Request[] = []
  try {
    globalThis.fetch = (async (input: string, init: RequestInit) => {
      const url = new URL(input)
      expect(url.origin).toBe(server)
      expect(init.credentials).toBe('omit')
      expect(init.redirect).toBe('error')
      expect(new Headers(init.headers).has('authorization')).toBe(false)
      expect(new Headers(init.headers).has('cookie')).toBe(false)
      expect(url.searchParams.has('perspectiveAccountUid')).toBe(false)
      const endpoint = url.pathname.slice('/api/'.length)
      const params = endpoint === 'Search' ? Object.fromEntries(url.searchParams)
        : decode(init.body as Uint8Array) as Record<string, unknown>
      expect(init.method ?? 'GET').toBe(endpoint === 'Search' ? 'GET' : 'POST')
      const call = {endpoint, params}
      calls.push(call)
      const result = handle(call)
      return result instanceof Response ? result : Response.json(result)
    }) as typeof fetch
    await run(calls)
  } finally { globalThis.fetch = original }
}

type Input = {query?: string; kind?: string; sort?: string; authors?: string[]; start?: string; end?: string;
  key?: string; operator?: string; value?: string; cursor?: string; origin?: string}
const load = (p: Input = {}) => loadExploreResults(p.origin ?? server, p.query ?? '', p.kind ?? 'All', p.sort ?? 'Relevance',
  p.authors ?? [], p.start ?? '', p.end ?? '', p.key ?? '', p.operator ?? '', p.value ?? '', p.cursor ?? '')
const doc = (name: string, title = name) => ({account: uid, path: `/${name}`, metadata: {name: title}})
const hit = (name: string, title = name) => ({type: 'document', id: {id: `${root}/${name}`}, title})
const target = (href: string) => addressRouteOfRef(decodeURIComponent(href.slice(3)))

test('browses server documents and spaces with typed predicates, sort and raw continuation tokens', async () => {
  await withReader(({endpoint, params}) => {
    expect(endpoint).toBe('QueryDocuments')
    if (params.filter.not) return params.pageToken ? {documents: [doc('later')]} : {documents: [doc('first')], nextPageToken: 'doc2'}
    return {documents: [{account: uid, metadata: {name: 'Reader space'}}]}
  }, async calls => {
    const first = await load({kind: 'Documents'})
    expect(first.rows).toEqual([{kind: 'Documents', title: 'first', detail: '', url: `${root}/first`, href: first.rows[0]?.href}])
    expect(target(first.rows[0]!.href)).toEqual({contextOrigin: server, link: `${root}/first`})
    expect(first.next).toBe('doc2')
    const second = await load({kind: 'Documents', cursor: first.next})
    expect(second.rows[0]?.title).toBe('later')
    expect(second.next).toBe('')
    const space = await load({kind: 'Spaces', sort: 'Title'})
    expect(space.rows[0]).toMatchObject({kind: 'Spaces', title: 'Reader space', url: root})
    expect(calls.map(x => x.params)).toEqual([
      {filter: {not: {filter: {pathMatch: {path: ''}}}}, sort: [{attribute: 'BUILTIN_SORT_ATTRIBUTE_UPDATE_TIME', descending: true}], pageSize: 25},
      {filter: {not: {filter: {pathMatch: {path: ''}}}}, sort: [{attribute: 'BUILTIN_SORT_ATTRIBUTE_UPDATE_TIME', descending: true}], pageSize: 25, pageToken: 'doc2'},
      {filter: {pathMatch: {path: ''}}, sort: [{attribute: 'BUILTIN_SORT_ATTRIBUTE_NAME'}], pageSize: 25},
    ])
  })
})

test('People browse and author search are anonymous and open active-reader profiles', async () => {
  await withReader(({endpoint, params}) => {
    if (endpoint === 'ListAccounts') return params.pageToken
      ? {accounts: [{id: other, homeDocumentInfo: {metadata: {name: 'Home fallback'}}}]}
      : {accounts: [{id: uid, profile: {name: 'A reader', description: 'Public bio'}}], nextPageToken: 'account2'}
    expect(endpoint).toBe('Search')
    expect(params).toMatchObject({query: 'reader', entityKindFilter: '[1,4]', contentTypeFilter: '[0,3]'})
    return {json: {entities: [{type: 'profile', id: {id: root}, title: 'A reader'}]}}
  }, async calls => {
    const first = await load({kind: 'People'})
    expect(first.rows[0]).toMatchObject({kind: 'People', title: 'A reader', detail: 'Public bio', url: `${root}/:profile`})
    const route = new URL(first.rows[0]!.href, server)
    expect(route.pathname).toBe(`/a/${uid}`)
    expect(route.searchParams.get('bookmarkServer')).toBe(server)
    expect(route.searchParams.get('bookmark')).toBe(`${root}/:profile`)
    expect((await load({kind: 'People', cursor: first.next})).rows[0]?.title).toBe('Home fallback')
    expect((await load({kind: 'People', query: ' reader '})).rows[0]?.url).toBe(`${root}/:profile`)
    expect(calls).toHaveLength(3)
  })
})

test('uses inclusive local calendar dates through a DST change, rejecting invalid ranges without a request', async () => {
  await withReader(() => ({}), async calls => {
    expect((await load({kind: 'Documents', start: '2026-02-29'})).error).toBe('Enter a valid date.')
    expect((await load({kind: 'Documents', start: '2026-11-02', end: '2026-11-01'})).error).toContain('end date')
    expect(calls).toHaveLength(0)
    expect((await load({start: '2026-11-01', end: '2026-11-01', authors: [uid, other, uid], key: 'Status', operator: 'Contains', value: 'open'})).error).toBe('')
    const start = new Date(2026, 10, 1).toISOString()
    const end = new Date(2026, 10, 2).toISOString()
    if (process.env.TZ === 'America/Los_Angeles') {
      expect(start).toBe('2026-11-01T07:00:00.000Z')
      expect(end).toBe('2026-11-02T08:00:00.000Z')
    }
    expect(calls[0]!.params.filter).toEqual({and: {filters: [
      {or: {filters: [{authorMatch: {author: uid}}, {authorMatch: {author: other}}]}},
      {timeRange: {field: 'UPDATE_TIME', start, end}},
      {stringMatch: {key: 'Status', value: 'open', caseSensitive: false}},
    ]}})
  })
})

test('preserves server relevance order, one request per text page', async () => {
  await withReader(({endpoint, params}) => {
    expect(endpoint).toBe('Search')
    return params.pageToken === 'text2' ? {entities: [hit('next')]} : {entities: [hit('z'), hit('a')], nextPageToken: 'text2'}
  }, async calls => {
    const first = await load({query: 'Seed'})
    expect(first.rows.map(r => r.title)).toEqual(['z', 'a'])
    expect(first.next).toBe('text2')
    expect((await load({query: 'Seed', cursor: first.next})).rows[0]?.title).toBe('next')
    expect(calls).toHaveLength(2)
  })
})

test('sorts across text pages, breaks ties by URL, and serves continuation without refetch', async () => {
  const bulk = Array.from({length: 27}, (_, i) => hit(`page-${String(i).padStart(2, '0')}`, 'seed'))
  await withReader(({endpoint, params}) => {
    expect(endpoint).toBe('Search')
    return params.pageToken ? {entities: [hit('late', 'A seed'), bulk[0]]} : {entities: [...bulk].reverse(), nextPageToken: 'later'}
  }, async calls => {
    const input = {query: 'Seed', kind: 'Documents', sort: 'Title'}
    const first = await load(input)
    expect(first.rows.map(r => r.url)).toEqual([`${root}/late`, ...bulk.slice(0, 24).map(h => h.id.id)])
    expect(first.next).not.toBe('')
    const second = await load({...input, cursor: first.next})
    expect(second.rows.map(r => r.url)).toEqual(bulk.slice(24).map(h => h.id.id))
    expect(second.next).toBe('')
    expect((await load({...input, origin: 'https://another.example', cursor: first.next})).error).toBe('Search failed')
    expect(calls).toHaveLength(2)
  })
})

test('date sort batches canonical timestamps and puts missing dates last', async () => {
  await withReader(({endpoint, params}) => {
    if (endpoint === 'Search') return {entities: [hit('missing'), hit('older'), hit('newer')]}
    expect(params.filter.or.filters).toEqual(['missing', 'older', 'newer'].map(path => ({urlMatch: {url: `${root}/${path}`}})))
    return {documents: [
      {...doc('older'), createTime: '2020-01-01T22:00:00.000Z', updateTime: '2024-01-01T22:00:00.000Z'},
      {...doc('newer'), createTime: '2022-01-01T22:00:00.000Z', updateTime: '2025-01-01T22:00:00.000Z'},
    ]}
  }, async calls => {
    expect((await load({query: 'Seed', sort: 'Recently updated'})).rows.map(r => r.title)).toEqual(['newer', 'older', 'missing'])
    expect((await load({query: 'Seed', sort: 'Oldest first'})).rows.map(r => r.title)).toEqual(['older', 'newer', 'missing'])
    expect(calls).toHaveLength(4)
  })
})

test('intersects passages and comments with their owners while preserving exact targets and plain match text', async () => {
  await withReader(({endpoint}) => endpoint === 'QueryDocuments' ? {documents: [doc('in')]} : {entities: [
    {type: 'document', title: 'A Seed passage', id: {id: `${root}/in`, version, blockRef: 'Block_1', blockRange: {start: 2, end: 6}}},
    {type: 'comment', title: 'Seed reply', id: {id: `${root}/in`}, commentId},
    {type: 'comment', title: 'Outside', id: {id: `${root}/out`}, commentId},
  ]}, async calls => {
    const result = await load({query: 'Seed', key: 'Status', operator: 'Exists'})
    expect(result.error).toBe('')
    expect(result.rows.map(row => [row.kind, row.title, target(row.href)])).toEqual([
      ['Text blocks', 'A Seed passage', {contextOrigin: server, link: `${root}/in?v=${version}#Block_1[2:6]`}],
      ['Conversations', 'Seed reply', {contextOrigin: server, link: `${root}/in/:comments/${commentId}`}],
    ])
    expect(calls[0]!.params.filter).toEqual({exists: {key: 'Status'}})
    expect(calls).toHaveLength(2)
  })
})

test('caps the intersection at 500, keeps the warning on continuation, and does not repeat requests', async () => {
  const matching = Array.from({length: 30}, (_, i) => hit(`match${i}`))
  let documentPages = 0
  await withReader(({endpoint, params}) => {
    if (endpoint === 'Search') return {entities: matching}
    expect(params.pageSize).toBe(100)
    const documents = Array.from({length: 100}, (_, i) => doc(`match${documentPages * 100 + i}`))
    return {documents, nextPageToken: `matching${++documentPages}`}
  }, async calls => {
    const input = {kind: 'Documents', query: 'Seed', key: 'Status', operator: 'Is', value: 'Open'}
    const first = await load(input)
    expect(first).toMatchObject({error: '', truncated: true})
    expect(first.rows.map(r => r.title)).toEqual(matching.slice(0, 25).map(r => r.title))
    expect(first.next).not.toBe('')
    const second = await load({...input, cursor: first.next})
    expect(second).toMatchObject({error: '', next: '', truncated: true})
    expect(second.rows.map(r => r.title)).toEqual(matching.slice(25).map(r => r.title))
    expect(calls).toHaveLength(6)
  })
})

test('distinguishes failed first and next pages, valid empties, and local Your spaces', async () => {
  await withReader(({endpoint, params}) => {
    if (endpoint === 'QueryDocuments') return {}
    if (params.query === 'empty') return {entities: []}
    if (params.query === 'broken') return {entities: 'unreadable'}
    if (params.pageToken) return Response.json({message: 'gateway failed'}, {status: 503})
    return {entities: [hit('first')], nextPageToken: 'fails'}
  }, async calls => {
    const empty = {rows: [], next: '', truncated: false, error: ''}
    expect(await load({kind: 'Your spaces', query: 'never sent'})).toEqual(empty)
    expect(await load({kind: 'Conversations'})).toEqual(empty)
    expect(calls).toHaveLength(0)
    expect(await load({kind: 'Documents'})).toEqual(empty)
    expect(await load({query: 'empty'})).toEqual(empty)
    expect(await load({query: 'broken'})).toEqual({...empty, error: 'Search failed'})
    const first = await load({query: 'Seed'})
    expect(first.rows).toHaveLength(1)
    expect(await load({query: 'Seed', cursor: first.next})).toEqual({...empty, error: 'Search failed'})
    expect(calls).toHaveLength(5)
  })
})

test('sorts People by display title across account pages, not by account ID', async () => {
  await withReader(({endpoint, params}) => {
    expect(endpoint).toBe('ListAccounts')
    expect(params.sortOptions).toBeUndefined()
    return params.pageToken ? {accounts: [{id: other, profile: {name: 'Aaron'}}]} :
      {accounts: [{id: uid, profile: {name: 'Zoe'}}], nextPageToken: 'accountsPage2'}
  }, async calls => {
    expect((await load({kind: 'People', sort: 'Title'})).rows.map(r => r.title)).toEqual(['Aaron', 'Zoe'])
    expect(calls).toHaveLength(2)
  })
})

test('bounds sorted Search reads and reports a continuation that exceeds the local window', async () => {
  let pages = 0
  await withReader(({endpoint, params}) => {
    expect(endpoint).toBe('Search')
    expect(params.pageSize).toBe('75')
    return {entities: [hit(`hit-${pages}`)], nextPageToken: `text${++pages}`}
  }, async calls => {
    const result = await load({kind: 'Documents', sort: 'Title', query: 'Seed'})
    expect(result).toMatchObject({error: '', next: '', truncated: true})
    expect(result.rows).toHaveLength(5)
    expect(calls).toHaveLength(5)
  })
})


test('passage runs preserve text and mark all case-insensitive literal matches', () => {
  const passage = 'Latest  block TEXT and latest [text].'
  const runs = explorePassageRuns(passage, 'latest\t[text] text')
  expect(runs.map(run => run.value).join('')).toBe(passage)
  expect(runs.filter(run => run.matched).map(run => run.value)).toEqual(['Latest', 'TEXT', 'latest', '[text]'])
  expect(explorePassageRuns(passage, '  ')).toEqual([])
})
