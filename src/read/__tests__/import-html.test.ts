import {expect, test} from 'bun:test'
import {importHtml, MAX_HTML_IMPORT_BYTES} from '../import-html'

test('uses the source title, preserving heading hierarchy, lists, code and Unicode link ranges', () => {
  const doc = importHtml(
    `<head><title>Field &amp; Stream</title></head><h1>Journal</h1>
    <p>🌿 <a href="../pond?q=1&amp;day=2">pond</a></p><ol><li>one<ul><li>nested</li></ul></li><li>two</li></ol>
    <p><img src="pics/map.png" alt="Map"></p><pre><code>const x = 1 &lt; 2\n</code></pre>`,
    {finalUrl: 'https://journal.example/2020/day/'},
  )
  expect(doc.title).toBe('Field & Stream')
  const [heading] = doc.blocks
  expect(heading.block).toMatchObject({type: 'Heading', text: 'Journal'})
  const [para, list, image, code] = heading.children!
  expect(para.block).toMatchObject({
    text: '🌿 pond',
    annotations: [{type: 'Link', starts: [2], ends: [6], link: 'https://journal.example/2020/pond?q=1&day=2'}],
  })
  expect(list.block.attributes?.childrenType).toBe('Ordered')
  expect(list.children![0].children![0].block.attributes?.childrenType).toBe('Unordered')
  expect(image.block).toMatchObject({type: 'Image', text: 'Map', link: 'https://journal.example/2020/day/pics/map.png'})
  expect(code.block).toMatchObject({type: 'Code', text: 'const x = 1 < 2'})
})

test('source text stays literal; embedded programs and document base are ignored', () => {
  const doc = importHtml(
    '<base href="https://other.example/"><style>unused</style><script>omitted</script><p>[label](path) &amp; <a href="next">next</a></p>',
    {filename: 'Notes.html'},
  )
  expect(doc.title).toBe('Notes')
  expect(doc.blocks.map((n) => n.block.text)).toEqual(['[label](path) & next'])
  expect(doc.blocks[0].block.annotations).toEqual([])
  expect(doc.warnings.map((w) => w.code)).toContain('unsafe-link')
})

test('limits size, nesting and final URL; promotes a heading when no title exists', () => {
  expect(importHtml('<h1>First</h1>').title).toBe('First')
  expect(() => importHtml('é'.repeat(MAX_HTML_IMPORT_BYTES))).toThrow('256 KiB')
  expect(() => importHtml('<section>'.repeat(60))).toThrow('complex')
  expect(() => importHtml('<p>one</p>', {finalUrl: 'file:///notes'})).toThrow('final URL')
})
