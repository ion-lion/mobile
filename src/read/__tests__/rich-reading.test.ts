import {expect, test} from 'bun:test'
import {richReading} from '../../../tools/test-server/rich-reading'
import {blocksToRows, type HMBlockNode} from '../markdown'
import {linkTarget} from '../ids'

const site = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const ctx = {server: 'http://localhost:4790', names: {[`hm://${site}`]: 'Field station'}}
const fixture = () => richReading(site, version) as HMBlockNode[]

test('table cells keep the header for their column ID even when serialized out of order', () => {
  const table = fixture().find((n) => n.block.type === 'Table')!
  table.children!.at(-1)!.children!.reverse()
  const [row] = blocksToRows([table], ctx)
  expect(row!.cells.map((c) => c.prefix + c.runs.map((r) => r.text).join(''))).toEqual([
    'Column 1: Station',
    'Column 2: Reading',
    'Row 1, Station: North ridge',
    'Row 1, Reading: 12 degrees',
  ])
})

test('annotated prose has code-point styled runs with destinations separate from their names', () => {
  const runs = blocksToRows(fixture(), ctx).find((r) => r.id === 'marks')!.runs
  expect(runs.map((r) => r.text).join('')).toBe('🌄 North ridge · link · Field station')
  expect(runs.find((r) => r.text === 'North')).toMatchObject({
    bold: true,
    italic: true,
    code: true,
    decoration: 'underline line-through',
  })
  expect(runs.filter((r) => r.href).map((r) => [r.text, r.href])).toEqual([
    ['link', linkTarget(`hm://${site}/future-block?v=${version}`, ctx.server)],
    ['Field station', linkTarget(`hm://${site}`, ctx.server)],
  ])
})
