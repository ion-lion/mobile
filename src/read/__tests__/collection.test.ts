import {expect, test} from 'bun:test'
import {collectionOf, collectionView} from '../collection'
import type {DocItem, HMBlockNode} from '../markdown'

const rows = Array.from({length: 62}, (_, i) => ({
  item: {id: String(i).padStart(2, '0'), title: `Specimen ${i}`, summary: i === 61 ? 'Hidden moonflower' : '', at: i < 2 ? 500 : 500 - i} as DocItem,
  attributes: JSON.stringify({rank: i > 59 ? undefined : i % 2 ? 10 : 2, tags: i % 2 ? ['blue', 'blue', 'gold'] : ['blue'], status: i % 2 ? 'open' : 'done'}),
}))
const view = (search = '', selections: string[] = [], sort = 'updated', desc = true, shown = 62, limit = 0) =>
  collectionView({rows, error: '', limit}, search, selections, sort, desc, shown, ['rank'])
const selection = (key: string, val: string) => JSON.stringify([key, val])

test('single self Query uses the published layout, limit, ordered visible columns and an explicit self target', () => {
  const content = [{block: {id: 'self', type: 'Query', attributes: {style: 'Table', banner: true, query: {limit: 22, includes: []}, table: {columns: [{id:'updated', visible: true}, {id:'metadata:rank', visible: true}, {id:'tags', visible: false}]}}}}] as HMBlockNode[]
  const result = collectionOf(content, 'site', ['atlas'])
  expect(result).toMatchObject({collectionBanner: true, collectionLayout: 'Table', collectionColumns: ['rank']})
  expect(JSON.parse(result.collectionQuery)).toMatchObject({limit: 22, includes: [{space: 'site', path: '/atlas', mode: 'Children'}]})
  expect(collectionOf(content, 'site', ['atlas']).collectionQuery).not.toBe('')
  expect(collectionOf([...content, ...content], 'site', ['atlas']).collectionQuery).toBe('')
  expect(collectionOf([{block: {...content[0]!.block, attributes: {query: {includes: [{space: 'other', path: '/atlas'}]}}}}], 'site', ['atlas']).collectionQuery).toBe('')
})

test('render window and signed limit do not truncate search or counts, including late summary matches', () => {
  const first = view('', [], 'updated', true, 50, 55)
  expect(first.total).toBe(62)
  expect(first.rows).toHaveLength(50)
  expect(first.rows.slice(0, 2).map(r => r.item.id)).toEqual(['00', '01'])
  expect(view('', [], 'updated', true, 100, 55).rows).toHaveLength(55)
  expect(view('MoOnFloWer', [], 'updated', true, 50, 2).rows.map(r => r.item.id)).toEqual(['61'])
})

test('facet counts ignore their own group, preserve zero selections and dedupe list values', () => {
  const filtered = view('', [selection('tags', 'gold'), selection('status', 'done'), selection('tags', 'missing')])
  expect(filtered.total).toBe(0)
  expect(filtered.facets.find(g => g.key === 'tags')?.choices.map(v => [v.label, v.count])).toEqual([['blue', 31], ['gold', 0], ['missing', 0]])
  expect(filtered.facets.find(g => g.key === 'status')?.choices.map(v => [v.label, v.count])).toEqual([['done', 0], ['open', 31]])
  expect(view('', [selection('tags', 'blue'), selection('tags', 'gold'), selection('status', 'done')]).total).toBe(31)
})

test('numeric ordering is typed and missing and tied values remain stable in both directions', () => {
  for (const desc of [false, true]) {
    const result = view('', [], 'rank', desc)
    expect(result.rows[0]?.cells).toEqual([desc ? '10' : '2'])
    expect(result.rows.slice(-2).map(r => r.item.id)).toEqual(['60', '61'])
    expect(result.rows.slice(0, 2).map(r => r.item.id)).toEqual(desc ? ['01', '03'] : ['00', '02'])
  }
})
