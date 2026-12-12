import {expect, test} from 'bun:test'
import {exploreResult, loadExploreText} from '../explore'
import {addressRouteOfRef} from '../ids'

const server = 'https://reader.example'
const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const root = `hm://${uid}`
const doc = `${root}/protocol`
const version = 'bafyreic34g6y6gu4bwr7petyiwqt3byl5gcf3jv5fn6ycpygpcz5npfzju'
const title = 'Seed Hypermedia'

function readTarget(href: string) {
  return addressRouteOfRef(decodeURIComponent(href.slice(3)))
}

test('passages retain the reading server, exact version, and block range', () => {
  const row = exploreResult(server, 'Text blocks', {
    type: 'document', title, id: {id: doc, version, blockRef: 'Block_1', blockRange: {start: 2, end: 6}},
  })!
  expect(readTarget(row.href)).toEqual({contextOrigin: server, link: `${doc}?v=${version}#Block_1[2:6]`})
  expect(row.document).toBe(doc)
})

test('comments open the owning thread at the match, not the document', () => {
  const commentId = `${uid}/z6GjdLNk32CLsN`
  const hit = {type: 'comment', title, id: {id: doc}, commentId}
  expect(readTarget(exploreResult(server, 'Conversations', hit)!.href)).toEqual({
    contextOrigin: server, link: `${doc}/:comments/${commentId}`,
  })
  expect(exploreResult(server, 'Conversations', {...hit, commentId: ''})).toBeNull()
})

test('root title matches open different destinations for Spaces and People', () => {
  const hit = {type: 'profile', title, id: {id: root}}
  expect(exploreResult(server, 'Spaces', hit)?.url).toBe(root)
  expect(exploreResult(server, 'People', hit)?.href).toStartWith(`/a/${uid}?`)
  expect(exploreResult(server, 'People', hit)?.url).toBe(`${root}/:profile`)
})

test('requests a typed page anonymously from only the chosen reader and keeps its token', async () => {
  const orig = globalThis.fetch
  const calls: URL[] = []
  try {
    globalThis.fetch = (async (input: string) => {
      calls.push(new URL(input))
      return Response.json({json: {entities: [{type: 'document', title, id: {id: doc}}], nextPageToken: 'next'}})
    }) as typeof fetch
    const page = await loadExploreText(server, ' seed ', 'Documents', 'prev')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.origin).toBe(server)
    expect(calls[0]!.pathname).toBe('/api/Search')
    expect(Object.fromEntries(calls[0]!.searchParams)).toMatchObject({query: 'seed', contentTypeFilter: '[0]', entityKindFilter: '[2]', pageToken: 'prev'})
    expect(calls[0]!.searchParams.has('perspectiveAccountUid')).toBe(false)
    expect(page.next).toBe('next')
    expect(page.rows.map(row => row.url)).toEqual([doc])
  } finally { globalThis.fetch = orig }
})

test('compiles OR authors, a half-open local-day range and attribute rules into one document predicate', async () => {
  const {documentPredicate} = await import('../explore')
  const start = '2026-11-01T07:00:00.000Z'
  const end = '2026-11-02T08:00:00.000Z' // DST day is 25 hours
  expect(documentPredicate({authors: [uid, 'second', uid], start, end, attributes: [
    {key: 'Status', operator: 'Is', value: 'Open'}, {key: 'Tag', operator: 'Contains', value: 'Seed'},
    {key: 'Priority', operator: 'Exists'},
  ]})).toEqual({and: {filters: [
    {or: {filters: [{authorMatch: {author: uid}}, {authorMatch: {author: 'second'}}]}},
    {timeRange: {field: 'UPDATE_TIME', start, end}},
    {comparison: {key: 'Status', operator: 'EQUAL', value: {stringValue: 'Open'}}},
    {stringMatch: {key: 'Tag', value: 'Seed', caseSensitive: false}}, {exists: {key: 'Priority'}},
  ]}})
  expect(() => documentPredicate({authors: [], attributes: [], start: end, end: start})).toThrow('end date')
})

test('walks the document query cursor with server-side sorting and reports a capped intersection', async () => {
  const {loadExploreIntersection} = await import('../explore')
  const {decode} = await import('../../crypto/cbor')
  const orig = globalThis.fetch
  const calls: any[] = []
  const filter = {exists: {key: 'Status'}}
  try {
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      expect(input).toBe(`${server}/api/QueryDocuments`)
      expect(init?.method).toBe('POST')
      calls.push(decode(init?.body as Uint8Array))
      return Response.json({json: {documents: [{account: uid, path: calls.length === 1 ? '/a' : '/b'}], nextPageToken: `page${calls.length}`}})
    }) as typeof fetch
    const result = await loadExploreIntersection(server, filter, 'Title', 2)
    expect([...result.documents]).toEqual([`${root}/a`, `${root}/b`])
    expect(result.truncated).toBe(true)
    expect(calls).toEqual([
      {filter, pageSize: 2, sort: [{attribute: 'BUILTIN_SORT_ATTRIBUTE_NAME'}]},
      {filter, pageSize: 1, sort: [{attribute: 'BUILTIN_SORT_ATTRIBUTE_NAME'}], pageToken: 'page1'},
    ])
  } finally { globalThis.fetch = orig }
})
