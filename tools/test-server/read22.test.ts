import {expect, test} from 'bun:test'
import {apiUrl} from '../../src/read/client'
import {fixtureUid} from './read15'
import {createRead22Fixture} from './read22'

const base = 'http://127.0.0.1:4793'
const resource = (path: string) => new Request(apiUrl(base, 'Resource', {id: `hm://${fixtureUid}/${path}`}))
const children = (path: string) =>
  new Request(
    apiUrl(base, 'Query', {
      includes: [{space: fixtureUid, path: `/${path}`, mode: 'Children'}],
    }),
  )

test('the author defaults live on a published self-query, including on a collection with no children', async () => {
  const f = createRead22Fixture()
  for (const [path, style, count] of [
    ['atlas', 'Card', 60],
    ['register', 'List', 3],
    ['ledger', 'Table', 3],
    ['empty', 'Table', 0],
  ] as const) {
    const doc = (await f.handle(resource(path)).json()).json.document
    expect(doc.content).toHaveLength(1)
    expect(doc.content[0].block).toMatchObject({
      type: 'Query',
      attributes: {
        style,
        banner: true,
        query: {
          limit: path === 'register' ? 2 : 75,
          includes: [{space: fixtureUid, path: `/${path}`, mode: 'Children'}],
        },
        table: {
          columns: [
            {id: 'metadata:Status', visible: true},
            {id: 'metadata:Rank', visible: true},
            {id: 'tags', visible: true},
          ],
        },
      },
    })
    expect((await f.handle(children(path)).json()).json.results).toHaveLength(count)
  }
})

test('atlas returns distinct direct children in wire order, with a late summary hit and typed, optional attributes', async () => {
  const f = createRead22Fixture()
  const rows: any[] = (await f.handle(children('atlas')).json()).json.results
  expect(new Set(rows.map((r) => r.id.path.join('/'))).size).toBe(60)
  expect(rows.slice(0, 2).map((r) => r.metadata.name)).toEqual(['Sample 02', 'Sample 01'])
  expect(rows[0].updateTime).toEqual(rows[1].updateTime)
  expect(rows.findIndex((r) => /moonflower/i.test(r.metadata.summary))).toBeGreaterThanOrEqual(50)
  expect(rows.filter((r) => /moonflower/i.test(r.metadata.name))).toHaveLength(0)
  expect(rows.filter((r) => r.metadata.Rank === 2)).toHaveLength(30)
  expect(rows.filter((r) => r.metadata.Rank === 10)).toHaveLength(15)
  expect(rows.filter((r) => !('Rank' in r.metadata))).toHaveLength(15)
  expect(rows.filter((r) => r.metadata.tags.includes('Blue') && r.metadata.tags.includes('Gold'))).toHaveLength(20)
  const doc = (await f.handle(resource('atlas/sample-60')).json()).json.document
  expect(doc.metadata).toEqual(rows.find((r) => r.metadata.name === 'Sample 60')!.metadata)
  expect(doc.content[0].block.type).toBe('Paragraph')
})

test('the controllable failure affects only the next atlas membership query', async () => {
  const f = createRead22Fixture()
  f.failNextChildren('atlas')
  expect(f.handle(resource('atlas')).status).toBe(200)
  expect(f.handle(children('register')).status).toBe(200)
  expect(f.handle(children('atlas')).status).toBe(503)
  expect((await f.handle(children('atlas')).json()).json.results).toHaveLength(60)
  expect(f.snapshot()).toMatchObject({injectedFailures: 1, rejected: 1, writes: 0, unknown: 0})
})
