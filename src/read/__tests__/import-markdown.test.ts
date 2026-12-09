import {describe, expect, test} from 'bun:test'
import {createChangeOps, type DocumentOperation} from '../../crypto/change'
import type {HMBlockNode} from '../../crypto/types'
import {importMarkdown, MarkdownImportError, MAX_MARKDOWN_IMPORT_BYTES} from '../import-markdown'
import {blocksToRows} from '../markdown'

const server = 'https://gateway.example'
const warnings = (r: ReturnType<typeof importMarkdown>) => r.warnings.map(({code}) => code)
const allBlocks = (nodes: HMBlockNode[]): HMBlockNode['block'][] =>
  nodes.flatMap(({block, children}) => [block, ...allBlocks(children ?? [])])

function expectError(source: string, code: MarkdownImportError['code']) {
  try {
    importMarkdown(source)
  } catch (error) {
    expect(error).toBeInstanceOf(MarkdownImportError)
    expect((error as MarkdownImportError).code).toBe(code)
    return
  }
  throw new Error(`Expected ${code}`)
}

describe('importMarkdown', () => {
  // Title precedence from desktop/src/components/import-doc-button.tsx. The quoted
  // colon and invalid YAML come from client/__tests__/markdown-frontmatter.test.ts.
  test('takes a quoted frontmatter title before H1 and never applies other metadata', () => {
    const result = importMarkdown(
      '\uFEFF---\r\ntitle: "Enterprise Edition: security and privacy model"\r\nsummary: What the instance keeps private\r\nappEnvironmentUrl: https://example.com\r\n---\r\n\r\n# Heading\r\n',
      'file.md',
    )
    expect(result.title).toBe('Enterprise Edition: security and privacy model')
    expect(result.blocks[0]?.block).toMatchObject({type: 'Heading', text: 'Heading'})
    expect(warnings(result)).toEqual(['frontmatter-fields'])
    expectError(
      '---\ntitle: Enterprise Edition: security and privacy model\nsummary: What the instance keeps private\n---\n\n# Heading\n',
      'invalid-frontmatter',
    )
    expectError('---\nother: &title Hello\ntitle: *title\n---\n', 'invalid-frontmatter')
    expectError('---\ntitle: Unclosed\n\n# Heading', 'invalid-frontmatter')
    expectError('---\ntitle: A\ntitle: B\n---\n', 'invalid-frontmatter')
  })

  test('promotes a plain leading H1, or uses the filename, without discarding later headings', () => {
    const result = importMarkdown(
      '\n# Document title\n\nOpening paragraph.\n\n## One\n\n### Two\n\nBody\n\n## Three\n',
      'C:\\private\\file.MARKDOWN',
    )
    expect(result.title).toBe('Document title')
    expect(result.warnings).toEqual([])
    expect(blocksToRows(result.blocks, {server}).map(({md, kind, level}) => [md, kind, level])).toEqual([
      ['Opening paragraph.', 'text', 0],
      ['One', 'heading', 0],
      ['Two', 'heading', 1],
      ['Body', 'text', 0],
      ['Three', 'heading', 0],
    ])
    expect(importMarkdown('plain body', 'C:\\private\\file.MARKDOWN').title).toBe('file')
    expect(importMarkdown('').title).toBe('Untitled')
    const formatted = importMarkdown('# A **bold** title')
    expect(formatted.title).toBe('A bold title')
    expect(formatted.blocks[0]?.block.annotations).toEqual([{type: 'Bold', starts: [2], ends: [6]}])
    expect(warnings(importMarkdown('#### Skipped levels'))).toEqual(['heading-level'])
  })

  test('keeps code indentation, nested fences, and inert fenced dialects', () => {
    // Nested fence and indentation cases from client/__tests__/markdown-lossless.test.ts.
    const result = importMarkdown(
      '# One\n\n## Two\n\n````md\n```\n  nested\n```\n````\n\n~~~seed-page extra\nhm://z6MkX/apps/example\n~~~',
    )
    expect(allBlocks(result.blocks).filter((b) => b.type === 'Code')).toMatchObject([
      {text: '```\n  nested\n```', attributes: {language: 'md'}},
      {text: 'hm://z6MkX/apps/example', attributes: {language: 'seed-page'}},
    ])
    expect(warnings(result)).toEqual(['code-info'])
  })

  test('preserves list kinds, item order, multiline children and task state through the reader', () => {
    const result = importMarkdown(
      '- [x] first\n\n  3. nested\n- second\n\n  continuation\n\nPlain\n\n1. next\n2. last\n\n> quoted',
    )
    expect(
      blocksToRows(result.blocks, {server}).map(({md, marker, depth, quote}) => [md, marker, depth, quote]),
    ).toEqual([
      ['\\[x\\] first', '•', 0, false],
      ['nested', '1.', 1, false],
      ['second', '•', 0, false],
      ['continuation', '', 1, false],
      ['Plain', '', 0, false],
      ['next', '1.', 0, false],
      ['last', '2.', 0, false],
      ['quoted', '', 0, true],
    ])
    expect(allBlocks(result.blocks).find((b) => b.attributes?.start === '3')).toMatchObject({
      type: 'Slot',
      attributes: {childrenType: 'Ordered', start: '3'},
    })
    expect(warnings(result)).toEqual(['task-list', 'list-start'])
    const tight = importMarkdown('- [X] **checked**\n- [ ] unchecked')
    expect(tight.blocks[0]?.children?.map(({block}) => block.text)).toEqual(['[x] checked', '[ ] unchecked'])
    expect(tight.blocks[0]?.children?.[0]?.block.annotations).toEqual([{type: 'Bold', starts: [4], ends: [11]}])
  })

  test('uses Unicode code-point annotation spans and handles references, entities and hard breaks', () => {
    const result = importMarkdown(
      '😀 [**café**][ref] _em_ ~~gone~~ `&copy;` &copy;  \nnext\nsoft\n\n[ref]: https://example.com/a_(b)?x=1&amp;y=2 "title"',
    )
    expect(result.blocks[0]?.block.text).toBe('😀 café em gone &copy; ©\nnext soft')
    expect(result.blocks[0]?.block.annotations).toEqual([
      {type: 'Bold', starts: [2], ends: [6]},
      {type: 'Link', starts: [2], ends: [6], link: 'https://example.com/a_(b)?x=1&y=2'},
      {type: 'Italic', starts: [7], ends: [9]},
      {type: 'Strike', starts: [10], ends: [14]},
      {type: 'Code', starts: [15], ends: [21]},
    ])
    expect(warnings(result)).toEqual(['link-title'])
    expect(blocksToRows(result.blocks, {server})[0]?.md).toContain('[**café**](/web/https%3A%2F%2Fexample.com%2Fa_%28b%29%3Fx%3D1%26y%3D2)')
  })

  test('keeps safe standalone image sources, captions and IPFS CIDs without fetching', () => {
    const cid = 'QmYwAPJzv5CZsnAzt8auVZRn6SdT7b8fQDbhPaHJKzHsHC'
    const result = importMarkdown(
      `![**Blue** &amp; gold](https://example.com/p.png "width=400")\n\n![caption](ipfs://${cid})\n\nBefore ![inline](https://example.com/a.png) after.`,
    )
    expect(result.blocks.map(({block}) => block.type)).toEqual(['Image', 'Image', 'Paragraph'])
    expect(result.blocks[0]?.block).toMatchObject({
      text: 'Blue & gold',
      attributes: {width: 400},
      annotations: [{type: 'Bold', starts: [0], ends: [4]}],
    })
    expect(blocksToRows(result.blocks, {server}).map(({src}) => src)).toEqual([
      'https://example.com/p.png',
      `${server}/hm/api/image/${cid}?size=L`,
      '',
    ])
    expect(result.blocks[2]?.block.annotations).toEqual([
      {type: 'Link', starts: [7], ends: [13], link: 'https://example.com/a.png'},
    ])
    expect(warnings(result)).toEqual(['inline-image'])
  })

  test('does not emit active HTML, embeds, file URLs, or unsafe destinations', () => {
    const result = importMarkdown(
      [
        '<iframe src="https://example.com"></iframe>',
        'Some <img src=x onerror=alert(1)> literal HTML.',
        '[x](JaVaScRiPt&colon;alert%281%29) [y](java&#x09;script:foo) [local](file:///etc/hosts) [relative](other.md) [slug](#heading)',
        '![SVG](data:image/svg+xml;base64,PHN2Zz4=) ![local](../photo.png) ![relative](//example.com/a) ![invalid](ipfs://nope)',
        '<!-- id:old type:Embed -->',
        '[website](https://example.com) [hm](hm://z6MkExample/note) <mailto:test@example.com>',
      ].join('\n\n'),
    )
    const raw = allBlocks(result.blocks)
    expect(raw.map((b) => b.type)).toEqual(['Code', 'Paragraph', 'Paragraph', 'Paragraph', 'Code', 'Paragraph'])
    expect(raw[4]?.id).not.toBe('old')
    expect(raw.slice(0, 5).flatMap((b) => b.annotations ?? [])).toEqual([])
    expect(raw[5]?.annotations?.map((a) => a.link)).toEqual([
      'https://example.com',
      'hm://z6MkExample/note',
      'mailto:test@example.com',
    ])
    expect(warnings(result)).toEqual(['raw-html', 'unsafe-link', 'unsafe-image'])
    const literal = blocksToRows(result.blocks, {server})[1]!.md
    expect(Bun.markdown.html(literal)).not.toContain('<img')
  })

  test('warns but preserves both desktop GFM table fixtures as literal source', () => {
    // frontend/apps/desktop/src/__tests__/markdown-import-tables.test.ts
    for (const md of [
      '| Name | Age |\n| ---- | --- |\n| Bob | 30 |\n| Ana | 27 |',
      'First Header  | Second Header\n------------- | -------------\nContent Cell  | Content Cell',
    ]) {
      const result = importMarkdown(md)
      expect(result.blocks[0]?.block).toMatchObject({type: 'Code', text: md})
      expect(warnings(result)).toEqual(['unsupported-block'])
    }
  })

  test('enforces UTF-8, malformed text, mark count, block count and depth limits', () => {
    expectError('é'.repeat(MAX_MARKDOWN_IMPORT_BYTES / 2 + 1), 'too-large')
    expectError('a\0b', 'invalid-text')
    expectError('a\uD800b', 'invalid-text')
    expectError('**x** '.repeat(257), 'too-complex')
    expectError('paragraph\n\n'.repeat(1_501), 'too-complex')
    expectError('> '.repeat(40) + 'deeply nested', 'too-complex')
    expectError('## heading\n'.repeat(2_049), 'too-complex')
  })

  test('emits deterministic unique tree IDs and blocks encodable as native change ops', () => {
    const source = '# Title\n\n## Section\n\n- one\n- two\n'
    const {title, blocks} = importMarkdown(source)
    expect(importMarkdown(source).blocks).toEqual(blocks)
    const ids = allBlocks(blocks).map(({id}) => id)
    expect(ids.every((id) => /^\w{8}$/.test(id))).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
    const ops: DocumentOperation[] = [{type: 'SetAttributes', attrs: [{key: ['name'], value: title}]}]
    const append = (nodes: HMBlockNode[], parent: string) => {
      if (!nodes.length) return
      ops.push({type: 'MoveBlocks', parent, blocks: nodes.map(({block}) => block.id)})
      for (const {block, children} of nodes) {
        ops.push({type: 'ReplaceBlock', block})
        append(children ?? [], block.id)
      }
    }
    append(blocks, '')
    expect(createChangeOps({ops, timestampMs: 1}).unsignedBytes.length).toBeGreaterThan(0)
  })
})
