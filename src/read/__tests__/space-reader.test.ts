import {afterEach, expect, spyOn, test} from 'bun:test'
import {fetchDocPage} from '../load'

const uid = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const server = 'https://reader-space.example'
const root = `hm://${uid}`
const child = `${root}/child`
const web = 'https://example.org/about?ref=a%2Fb#team'
const heading = {block: {type: 'Heading', id: 'intro', text: 'Introduction'}}
const nav = (id: string, text: string, link: string) => ({block: {id, type: 'Link', text, link}})
let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

function fixture(metadata: Record<string, unknown>, home: unknown) {
  const reads: string[] = [], queries: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input)), id = url.searchParams.get('id')!
    if (url.pathname === '/api/Resource') {
      reads.push(id)
      if (id === root && home === null) return new Response('', {status: 503})
      return Response.json({json: {type: 'document', document: id === root ? home : {
        account: uid, path: '/child', metadata, content: [heading], version: 'child-v1',
      }}})
    }
    if (url.pathname === '/api/Query') queries.push(url.searchParams.get('includes')!)
    return Response.json({json: {results: []}})
  })
  return {reads, queries}
}

test('Home and child apply ordered usable root links and hide only automatic directory results', async () => {
  const {reads, queries} = fixture({name: 'Child', showOutline: false, contentWidth: 'S'}, {
    account: uid, path: '', metadata: {name: 'Site', theme: {headerLayout: 'Center'}, contentWidth: 'L', showOutline: true,
      showDocumentBrowser: false, showConversations: false, showActivity: false, showCollectionControls: false},
    content: [heading], detachedBlocks: {navigation: {children: [
      nav('web', ' Team ', web), nav('blank', ' ', child), nav('scheme', 'Not a route', 'javascript:void(0)'),
      {block: {type: 'Paragraph'}}, nav('seed', 'Child', `${child}#intro`),
    ]}},
  })
  for (const address of [root, child]) {
    const page = await fetchDocPage(server, address)
    expect(page).toMatchObject({error: '', exactUrl: address, siteName: 'Site', showDocumentBrowser: false,
      showConversations: false, showActivity: false, showCollectionControls: false, showOutline: true,
      contentWidth: 'L', headerLayout: 'Center', siteLinks: [
        {id: 'web', text: 'Team', href: `/web/${encodeURIComponent(web)}`},
        {id: 'seed', text: 'Child', href: `/d/${encodeURIComponent(`@read:${server}|${child}#intro`)}`},
      ], blocks: [{id: 'intro'}], children: []})
  }
  expect(reads).toEqual([root, child, root])
  expect(queries).toEqual([])
})

test('child display takes local width and outline when absent at home; child activity veto wins', async () => {
  fixture({showConversations: false, showActivity: false, showDocumentBrowser: false, showCollectionControls: false,
    contentWidth: 'S', showOutline: false}, {account: uid, path: '', metadata: {showActivity: true, layout: 'Seed/Experimental/Newspaper'}})
  expect(await fetchDocPage(server, child)).toMatchObject({error: '', headerLayout: 'Center', contentWidth: 'S',
    showOutline: false, showConversations: true, showActivity: false, showDocumentBrowser: true, showCollectionControls: true})
})

test('unavailable root does not make a readable child fail or borrow navigation from another space', async () => {
  fixture({name: 'Still readable'}, null)
  expect(await fetchDocPage(server, child)).toMatchObject({error: '', title: 'Still readable', headerLayout: '', contentWidth: 'M',
    showOutline: true, showConversations: true, showDocumentBrowser: true, showActivity: true, showCollectionControls: true,
    siteLinks: [], siteIcon: '', siteName: ''})
})
