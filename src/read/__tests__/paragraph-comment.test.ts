import {expect, spyOn, test} from 'bun:test'
import {addressRouteOfRef, hmUrl, linkTarget} from '../ids'
import {loadDoc} from '../load'
import {blocksToRows} from '../markdown'

const uid = 'z6MkgisVMELvqnsCo3dYmtVpy8PiqPGMVwfAyBWFn84vebq4'
const ref = `${uid}/a b%literal`
const address = hmUrl(ref)
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const pinned = `${address}?v=${version}`
const server = 'https://quote.example'

test('only real nonempty Paragraph rows get a Comment address', () => {
  const rows = blocksToRows([
    {block: {id: 'passage', type: 'Paragraph', text: 'A😀BéZ'}},
    {block: {id: 'marked', type: 'Paragraph', text: 'A😀BéZ', annotations: [{type: 'Bold', starts: [0], ends: [2]}]}},
    {block: {id: 'heading', type: 'Heading', text: 'Heading'}},
    {block: {id: 'future', type: 'FutureBlock', text: 'Fallback text'}},
    {block: {id: 'blank', type: 'Paragraph', text: '   '}},
    {block: {id: 'bad#id', type: 'Paragraph', text: 'Unaddressable'}},
  ], {server, comment: {pinnedUrl: pinned, offset: 0}})
  expect(rows.map(({id, kind, commentUrl}) => [id, kind, commentUrl])).toEqual([
    ['passage', 'text', `${pinned}#passage`],
    ['marked', 'text', `${pinned}#marked`],
    ['heading', 'heading', ''],
    ['future', 'text', ''],
    ['blank', 'text', ''],
    ['bad#id', 'text', ''],
  ])
  expect(rows[0]).toMatchObject({selectionOffset: 0, selectionSurrogates: [2]})
  expect(rows[1]).toMatchObject({selectionOffset: -1})
})

test('quote hrefs resolve on their own server to the paragraph at latest or at the pinned version', async () => {
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (request) => {
    const requested = new URL(String(request))
    expect(requested.origin).toBe(server)
    const id = requested.searchParams.get('id')
    expect([address, pinned]).toContain(id as string)
    return Response.json({json: {type: 'document', document: {
      account: uid, path: '/a b%literal', version,
      content: [{block: {id: 'parent', type: 'Heading', text: 'A heading'}, children: [
        {block: {id: 'passage', type: 'Paragraph', text: id === pinned ? 'A😀BéZ' : 'Current text'}},
      ]}],
    }}})
  })
  try {
    for (const [url, md] of [[`${address}#passage`, 'Current text'], [`${pinned}#passage`, 'A😀BéZ']]) {
      const href = linkTarget(url!, server)
      const route = decodeURIComponent(href.slice(3))
      expect(addressRouteOfRef(route)).toEqual({link: url!, contextOrigin: server})
      const page = await loadDoc('https://different.example', route)
      expect(page).toMatchObject({error: '', server, uid, path: 'a b%literal', version})
      expect(page.blocks.map((b) => [b.id, b.md, b.commentUrl])).toEqual([['passage', md, `${pinned}#passage`]])
    }
    const focused = await loadDoc(server, `${pinned}#passage[1:4]`)
    expect(focused.blocks[0]).toMatchObject({md: '😀Bé', commentUrl: `${pinned}#passage`, selectionOffset: 1, selectionSurrogates: [1]})
    const heading = await loadDoc(server, `${pinned}#parent[0:1]`)
    expect(heading.blocks[0]).toMatchObject({kind: 'text', commentUrl: ''})
  } finally {
    fetch.mockRestore()
  }
})
