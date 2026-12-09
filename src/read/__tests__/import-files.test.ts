import {expect, mock, test} from 'bun:test'
import {prepareImportFiles, MAX_IMPORT_DOCUMENTS, MAX_IMPORT_ENTRIES, MAX_IMPORT_TOTAL_BYTES} from '../import-files'
import {MAX_MARKDOWN_IMPORT_BYTES} from '../import-markdown'

const neverRead = mock(async () => {
  throw new Error('unexpected read')
})
test('prepares supported entries only, in picker order, using the Markdown converter', async () => {
  const md = mock(async () => '---\ntitle: From header\n---\n\n## Section')
  const r = await prepareImportFiles({
    kind: 'folder',
    entries: [
      {name: 'a/image.jpg', readText: neverRead},
      {name: 'a/DOC.Markdown', readText: md},
      {name: 'b/Article.TEX', readText: async () => '\\section{First}'},
    ],
  })
  expect(r.documents.map((d) => [d.format, d.filename, d.title])).toEqual([
    ['markdown', 'DOC.Markdown', 'From header'],
    ['latex', 'Article.TEX', 'Article'],
  ])
  expect(r.documents[1]!.blocks[0]!.block.text).toBe('First')
  expect(r.skipped).toBe(1)
  expect(md).toHaveBeenCalledWith(MAX_MARKDOWN_IMPORT_BYTES)
  expect(neverRead).not.toHaveBeenCalled()
})

test('empty folder, unsupported folder and unsupported single file return feedback without reads', async () => {
  const file = {name: 'misc.xml', readText: neverRead}
  for (const entries of [[], [file]]) {
    const r = await prepareImportFiles({kind: 'folder', entries})
    expect(r.message).toContain('folder')
    expect(r.documents).toHaveLength(0)
    expect(r.skipped).toBe(entries.length)
  }
  expect((await prepareImportFiles({kind: 'file', file})).message).toContain('Select')
  expect(neverRead).not.toHaveBeenCalled()
})

test('preflights entry, document and declared byte limits before any read', async () => {
  const f = {name: 'a.md', readText: neverRead}
  for (const entries of [
    Array(MAX_IMPORT_ENTRIES + 1).fill({...f, name: 'x.bin'}),
    Array(MAX_IMPORT_DOCUMENTS + 1).fill(f),
    [f, {...f, sizeBytes: -1}],
    [f, {...f, sizeBytes: MAX_MARKDOWN_IMPORT_BYTES + 1}],
    Array(9).fill({...f, sizeBytes: MAX_MARKDOWN_IMPORT_BYTES}),
  ])
    await expect(prepareImportFiles({kind: 'folder', entries})).rejects.toThrow()
  expect(neverRead).not.toHaveBeenCalled()
})

test('checks actual UTF-8 bytes despite understated size and enforces remaining read budget', async () => {
  await expect(
    prepareImportFiles({
      kind: 'file',
      file: {name: 'a.md', sizeBytes: 1, readText: async () => 'é'.repeat(MAX_MARKDOWN_IMPORT_BYTES / 2 + 1)},
    }),
  ).rejects.toThrow()
  const text = '```\n' + 'x'.repeat(MAX_MARKDOWN_IMPORT_BYTES - 9) + '\n```'
  const last = mock(async () => '123456789')
  const entries = [
    ...Array(MAX_IMPORT_TOTAL_BYTES / MAX_MARKDOWN_IMPORT_BYTES).fill({name: 'a.md', readText: async () => text}),
    {name: 'z.md', readText: last},
  ]
  await expect(prepareImportFiles({kind: 'folder', entries})).rejects.toThrow()
  expect(last).toHaveBeenCalledWith(8)
})
