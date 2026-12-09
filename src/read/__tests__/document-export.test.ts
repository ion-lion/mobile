// pkg:read — portable package planning only; no gateway, filesystem, native share, or renderer dependencies.
import {describe, expect, test} from 'bun:test'
import {planDocumentExport} from '../document-export'
import type {HMBlock, HMBlockNode} from '../markdown'

let id = 0
function node(type: string, block: Partial<HMBlock> = {}, children?: HMBlockNode[]): HMBlockNode {
  return {block: {id: String(++id), type, ...block}, children}
}

const photo = 'ipfs://bafyImage'
const notes = 'ipfs://bafyFile'
const clip = 'ipfs://bafyVideo'
const tweet = 'https://x.com/seed/status/123'
const web = 'https://example.org/note?v=1&l#part'
const allMedia = (plan: ReturnType<typeof planDocumentExport>) => new Set(plan.media.map(({source}) => source))

// Captured by running convertBlocksToMarkdown from Seed c336474f589a0cc5ede256ed76860042060212fe
// on equivalent EditorBlocks (explicit heading level and string media props), before desktop file I/O.
// Keep the emitted escapes/spacing here rather than representing the desktop output as idealized Markdown.
const desktopMarkdown = [
  '---',
  'title: Field Notes',
  'icon: ipfs://bafyIcon',
  'cover_image: ipfs://bafyCover',
  'created_at: 2023-11-14T22:13:20.120Z',
  'path: /field-notes',
  '---',
  '',
  '# Overview',
  '',
  String.raw`Read **bold** and *italic* then [site](https://example.org/note?v=1\&l#part).`,
  '',
  '*   One',
  '',
  '    1.  Inner',
  '',
  '*   Two',
  '',
  '> *   Quoted',
  '>',
  '> *   Again',
  '',
  '```js',
  'let x = 1;',
  '```',
  '',
  '![Caption](media/file-1 "Photo.jpg | width=50%")',
  '',
  String.raw`\[Notes.pdf]\(media/file-2 "size=120")`,
  '',
  String.raw`!\[Clip.mp4]\(media/file-3 "width=80")`,
  '',
  '$$x^2$$',
  '',
  String.raw`\[\[tweet(https\://x.com/seed/status/123)]]`,
  '',
  '*under*',
  '',
].join('\n')

describe('planDocumentExport', () => {
  test('compares one HM fixture with captured desktop serializer output, accounting for intentional differences', () => {
    const plan = planDocumentExport({
      metadata: {name: 'Field Notes', summary: 'Original summary', icon: 'ipfs://bafyIcon', cover: 'ipfs://bafyCover'},
      path: '/field-notes',
      createTime: {seconds: '1700000000', nanos: 120000000},
      content: [
        node('Heading', {text: 'Overview'}),
        node('Paragraph', {
          text: 'Read bold and italic then site.',
          annotations: [
            {type: 'Bold', starts: [5], ends: [9]},
            {type: 'Italic', starts: [14], ends: [20]},
            {type: 'Link', starts: [26], ends: [30], link: web},
          ],
        }),
        node('Slot', {attributes: {childrenType: 'Unordered'}}, [
          node('Paragraph', {text: 'One', attributes: {childrenType: 'Ordered'}}, [node('Paragraph', {text: 'Inner'})]),
          node('Paragraph', {text: 'Two'}),
        ]),
        node('Slot', {attributes: {childrenType: 'Blockquote'}}, [
          node('Paragraph', {text: 'Quoted'}),
          node('Paragraph', {text: 'Again'}),
        ]),
        node('Code', {text: 'let x = 1;', attributes: {language: 'js'}}),
        node('Image', {text: 'Caption', link: photo, attributes: {name: 'Photo.jpg', width: 50}}),
        node('File', {link: notes, attributes: {name: 'Notes.pdf', size: 120}}),
        node('Video', {link: clip, attributes: {name: 'Clip.mp4', width: 80}}),
        node('Math', {text: 'x^2'}),
        node('WebEmbed', {link: tweet}),
        node('Paragraph', {text: 'under', annotations: [{type: 'Underline', starts: [0], ends: [5]}]}),
      ],
    })
    expect(plan.folder).toBe('Field Notes')
    expect(plan.markdownFilename).toBe('Field Notes.md')
    expect(plan.media).toEqual([
      {source: photo, filename: 'Photo.jpg'},
      {source: notes, filename: 'Notes.pdf'},
      {source: clip, filename: 'Clip.mp4'},
    ])
    const expected = desktopMarkdown
      // Quote scalar metadata safely and retain a summary that desktop currently omits.
      .replace(/^(title|icon|cover_image|created_at|path): (.+)$/gm, '$1: "$2"')
      .replace('title: "Field Notes"', 'title: "Field Notes"\nsummary: "Original summary"')
      // Compact list spacing, paragraph quotes (not HTML li artifacts), and an equivalent link spelling.
      .replace('*   One\n\n    1.  Inner\n\n*   Two', '* One\n\n  1. Inner\n* Two')
      .replace('> *   Quoted\n>\n> *   Again', '> Quoted\n>\n> Again')
      .replace(String.raw`\&l`, '&l')
      // Real sibling links rather than placeholders or the serializer's escaped raw link syntax.
      .replace('media/file-1', './Photo.jpg')
      .replace(String.raw`\[Notes.pdf]\(media/file-2 "size=120")`, '[Notes.pdf](./Notes.pdf "size=120")')
      .replace(String.raw`!\[Clip.mp4]\(media/file-3 "width=80")`, '![Clip.mp4](./Clip.mp4 "width=80")')
      .replace(String.raw`\[\[tweet(https\://x.com/seed/status/123)]]`, `[[tweet(${tweet})]]`)
    expect(plan.markdown(allMedia(plan))).toBe(expected)
  })

  test('plans nested attachments exactly once and only rewrites the supplied, included sources', () => {
    const source = 'https://example.org/assets/Caf%C3%A9%20%281%29%20%23%25.png?size=full#anchor'
    const missing = 'ipfs://bafyMissing'
    const content = [
      node('Heading', {text: 'Outer', attributes: {childrenType: 'Group'}}, [
        node('Heading', {text: 'Inner'}, [node('Image', {text: 'Alt', link: source})]),
        node('File', {attributes: {name: 'Duplicate.png'}, link: source}),
        node('File', {attributes: {name: 'Unavailable.pdf'}, link: missing}),
        node('Paragraph', {text: 'The original', annotations: [{type: 'Link', starts: [4], ends: [12], link: source}]}),
      ]),
    ]
    const before = structuredClone(content)
    const plan = planDocumentExport({content})
    expect(plan.media).toEqual([
      {source, filename: 'Café (1) #%.png'},
      {source: missing, filename: 'Unavailable.pdf'},
    ])
    const partial = plan.markdown(new Set([source, './Unavailable.pdf']))
    expect(partial).toContain('# Outer\n\n## Inner')
    expect(partial).toContain('![Alt](./Caf%C3%A9%20%281%29%20%23%25.png)')
    expect(partial).toContain('[Duplicate.png](./Caf%C3%A9%20%281%29%20%23%25.png)')
    expect(partial).toContain(`[Unavailable.pdf](${missing})`)
    expect(partial).toContain(`The [original](${source})`)
    expect(plan.markdown(new Set())).toContain(`![Alt](${source})`)
    expect(plan.markdown(allMedia(plan))).toContain('[Unavailable.pdf](./Unavailable.pdf)')
    expect(content).toEqual(before)
  })

  test('does not crawl other documents, link annotations, queries, web embeds or hosted video', () => {
    const pinned = 'hm://z6MkAccount/other?v=bafyOld&l#block[1:5]'
    const hosted = 'https://www.youtube.com/watch?v=123'
    const plan = planDocumentExport({
      content: [
        node('Embed', {link: pinned, text: 'Reference'}),
        node('Button', {link: web, attributes: {name: 'Visit'}}),
        node('Query', {attributes: {query: {includes: [{space: 'z6MkAccount', path: '/other'}]}}}),
        node('Video', {link: hosted, attributes: {name: 'Watch'}}),
        node('WebEmbed', {link: 'https://example.org/embed', text: 'External widget'}),
        node('Paragraph', {
          text: '😀 see \ufffc or relative',
          annotations: [
            {type: 'Embed', starts: [6], ends: [7], link: pinned},
            {type: 'Link', starts: [11], ends: [19], link: '../other.md#part'},
          ],
        }),
      ],
    })
    expect(plan.media).toEqual([])
    const md = plan.markdown(new Set())
    expect(md).toContain(`[Reference](${pinned})`)
    expect(md).toContain(`[Visit](${web})`)
    expect(md).toContain(`[Watch](${hosted})`)
    expect(md).not.toContain('![Watch]')
    expect(md).toContain('[External widget](https://example.org/embed)')
    expect(md).toContain(
      `😀 see [hm://z6MkAccount/other?v=bafyOld\\&l#block\\[1:5\\]](${pinned}) or [relative](../other.md#part)`,
    )
    expect(md).not.toContain('includes')
  })

  test('sanitizes path components and resolves collisions against the Markdown name, case and Unicode', () => {
    const huge = `${'📷'.repeat(120)}.jpg`
    const candidates = [
      'album.MD',
      'album-2.md',
      'Écho.png',
      'E\u0301CHO.PNG',
      '../../unsafe\\aux?.pdf',
      'NUL.txt',
      huge,
      huge,
    ]
    const plan = planDocumentExport({
      metadata: {name: 'Album'},
      content: candidates.map((name, i) => node('File', {link: `ipfs://bafy${i}`, attributes: {name}})),
    })
    const names = plan.media.map(({filename}) => filename)
    expect(names.slice(0, 6)).toEqual([
      'album-2.MD',
      'album-2-2.md',
      'Écho.png',
      'ÉCHO-2.PNG',
      '-..-unsafe-aux-.pdf',
      '_NUL.txt',
    ])
    expect(names[6]).toMatch(/\.jpg$/)
    expect(names[7]).toMatch(/-2\.jpg$/)
    for (const name of names) {
      expect(new TextEncoder().encode(name).byteLength).toBeLessThanOrEqual(180)
      expect(name).not.toMatch(/^[.\s]|[.\s]$|[/:\\]/)
    }
    expect(planDocumentExport({metadata: {name: 'CON.txt'}}).folder).toBe('_CON.txt')
    expect(planDocumentExport({metadata: {name: '..'}}).folder).toBe('Document')
  })

  test('preserves the displayed title and summary without allowing metadata to break front matter', () => {
    const title = '../Trip: "Japan"\n---\n# fake body'
    const summary = 'line one\r\n---\nline two\u0085\u2028'
    const plan = planDocumentExport({
      metadata: {name: title, summary, cover: {private: 'do not serialize'}, login: 'do not serialize'},
      createTime: {seconds: '9999999999999999999999', nanos: 0},
      path: '/path\n---',
    })
    expect(plan.title).toBe(title)
    expect(plan.folder).not.toMatch(/[:/\r\n]/)
    const lines = plan.markdown(new Set()).split('\n')
    expect(lines.filter((line) => line === '---')).toHaveLength(2)
    expect(JSON.parse(lines[1].slice('title: '.length))).toBe(title)
    expect(JSON.parse(lines[2].slice('summary: '.length))).toBe(summary)
    expect(lines).toContain('cover_image: ""')
    expect(lines).toContain('created_at: ""')
    expect(lines).toContain('path: "/path\\n---"')
    expect(lines.join('\n')).not.toContain('do not serialize')
  })

  test('accepts an empty home or titled document and omits absent summary content', () => {
    const plan = planDocumentExport({metadata: {name: {bad: true}, summary: '  '}, path: '/not-a-title'})
    expect(plan.title).toBe('Document')
    expect(plan.folder).toBe('Document')
    expect(plan.markdownFilename).toBe('Document.md')
    expect(plan.media).toEqual([])
    expect(plan.markdown(new Set())).toBe(
      '---\ntitle: "Document"\nicon: ""\ncover_image: ""\ncreated_at: ""\npath: "/not-a-title"\n---\n\n',
    )
    expect(
      planDocumentExport({metadata: {name: 'Untitled draft'}, createTime: '2026-12-01T00:00:00Z'}).markdown(new Set()),
    ).toContain('created_at: "2026-12-01T00:00:00Z"')
  })

  test('leaves labels for unsafe or malformed media and ignores malformed annotations', () => {
    const refs = [
      'javascript:alert(1)',
      'file:///etc/passwd',
      '//example.org/file',
      '../secret',
      'http://',
      'https://user:password@example.org/a',
      'ipfs://bafy/%2e%2e/secret',
      'ipfs://bafy/dir%2Fname',
      'https://host/a\nb',
    ]
    const plan = planDocumentExport({
      content: [
        ...refs.map((link, i) => node('File', {link, text: `Item ${i}`})),
        node('Paragraph', {
          text: '[text]',
          annotations: [
            {type: 'Link', starts: [0], ends: [6], link: 'data:text/html,x'},
            {type: 'Bold', starts: [0, 1.1, -1, 0], ends: [Infinity, 3, 4, 99]},
          ],
        }),
        node('Slot', {attributes: {childrenType: 'Blockquote'}}),
      ],
    })
    expect(plan.media).toEqual([])
    const md = plan.markdown(new Set(refs))
    for (const [i, link] of refs.entries()) {
      expect(md).not.toContain(link)
      expect(md).toContain(`Item ${i}`)
    }
    expect(md).toEndWith('\\[text\\]\n')
  })

  test('retains table order, raw code and marked text without pulling in linked destinations', () => {
    const header = node('TableRow', {attributes: {isHeader: true}}, [
      node('Paragraph', {text: 'B', attributes: {columnId: 'b'}}),
      node('Paragraph', {text: 'A', attributes: {columnId: 'a'}}),
    ])
    const plan = planDocumentExport({
      content: [
        node('Table', {}, [
          node('TableColumn', {id: 'a'}),
          node('TableColumn', {id: 'b'}),
          header,
          node('TableRow', {}, [node('Paragraph', {text: '1 | 2', attributes: {columnId: 'a'}})]),
        ]),
        node('Code', {text: '<div>&amp;\n```\n</div>', attributes: {language: 'html\n# invalid'}}),
        node('Paragraph', {
          text: '😀 old a`b',
          annotations: [
            {type: 'Strike', starts: [2], ends: [5]},
            {type: 'Code', starts: [6], ends: [9]},
          ],
        }),
      ],
    })
    const md = plan.markdown(new Set())
    expect(md).toContain('| A | B |\n| --- | --- |\n| 1 \\| 2 |  |')
    expect(md).toContain('````plaintext\n<div>&amp;\n```\n</div>\n````')
    expect(md).toContain('😀 ~~old~~ ``a`b``')
  })
})
