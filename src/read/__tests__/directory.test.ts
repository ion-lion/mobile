import {expect, test} from 'bun:test'
import {treeOrder} from '../load'

const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const server = 'https://other.example'
const row = (path: string[], type = '', collection = false) => ({path, metadata: {name: 'Same title', type}, isCollection: collection})

test('same-title resources retain independent identities, indexed kinds and tree depth', () => {
  const rows = treeOrder(server, uid, [row(['a']), row(['a', 'list'], '', true), row(['app name'], 'hm://hyper.media/app'), row(['ion'], 'hm://hyper.media/agent', true), {...row(['private']), visibility: 2}])
  expect(rows.map((r) => [r.path, r.depth, r.kind])).toEqual([
    ['ion', 0, 'Agent'], ['app name', 0, 'App'], ['a', 0, 'Document'], ['a/list', 1, 'Collection'],
  ])
})

test('typed marks follow signed metadata, not names, paths or collection status', () => {
  const rows = treeOrder(server, uid, [
    row(['app'], 'hm://hyper.media/app'), row(['app', 'run'], 'hm://hyper.media/tool', true),
    row(['app', 'wake'], 'hm://hyper.media/trigger'), row(['app', 'tools']), row(['app', 'pages'], 'hm://hyper.media/page'),
    row(['tools'], 'hm://example.test/tool', true), row(['agent'], 'hm://hyper.media/agent'),
  ])
  expect(Object.fromEntries(rows.map(r => [r.path, r.kind]))).toEqual({
    app: 'App', 'app/run': 'Tool', 'app/wake': 'Trigger', 'app/tools': 'Document', 'app/pages': 'Document',
    tools: 'Collection', agent: 'Agent',
  })
})
