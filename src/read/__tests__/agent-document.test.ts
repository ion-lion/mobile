import {afterEach, expect, spyOn, test} from 'bun:test'
import {agentCards} from '../agent-document'
import {fetchDocPage} from '../load'

const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const server = 'https://agent-document.test'
const runtime = 'https://agent-runtime.test'
const url = `hm://${uid}/agent`
const embed = (id: string, href = `${url}/${id}`) => ({block: {id, type: 'Embed', link: href, attributes: {view: 'Card'}}})
const child = (slug: string, type: string) => ({id: {uid, path: ['agent', slug]}, type: 'document', metadata: {type: `hm://hyper.media/${type}`, name: slug}})
let fetchSpy: ReturnType<typeof spyOn> | undefined
afterEach(() => fetchSpy?.mockRestore())

test('public resources require both a signed Card link and a visible, correctly typed direct child', () => {
  const {cards, blocks} = agentCards(server, uid, ['agent'], [
    embed('app'), embed('tool2'), embed('page'), embed('tool1'), embed('repeated', `${url}/tool2`), embed('trigger'),
    embed('private'), embed('moved'), embed('foreign'), embed('pinned', `${url}/other?v=version`),
    embed('grandchild', `${url}/nested/grandchild`),
  ], [
    child('tool1', 'tool'), child('tool2', 'tool'), child('page', 'page'), child('trigger', 'trigger'), child('app', 'app'),
    child('unlisted', 'tool'), {...child('private', 'tool'), visibility: 2}, {...child('moved', 'app'), redirectInfo: {}},
    {...child('foreign', 'tool'), id: {uid: 'other', path: ['agent', 'foreign']}}, child('other', 'page'),
    {...child('grandchild', 'tool'), id: {uid, path: ['agent', 'nested', 'grandchild']}},
  ])
  expect(cards.map(({title, kind}) => [title, kind])).toEqual([
    ['tool2', 'Tool'], ['tool1', 'Tool'], ['page', 'Page'], ['trigger', 'Trigger'], ['app', 'App'],
  ])
  expect([...blocks]).toEqual(['app', 'tool2', 'page', 'tool1', 'repeated', 'trigger'])
})

test('opening the agent publication reads public Seed data only, and groups cards after instructions', async () => {
  const requests: URL[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const request = new URL(String(input))
    requests.push(request)
    if (request.pathname === '/api/Resource') return Response.json({json: {type: 'document', document: {
      account: uid, path: '/agent', metadata: {name: 'Agent', type: 'hm://hyper.media/agent', agentServerUrl: runtime},
      content: [{block: {id: 'instructions', type: 'Paragraph', text: 'Read me'}}, embed('tool')], authors: [],
    }}})
    if (request.pathname === '/api/Query') return Response.json({json: {results: [child('tool', 'tool')]}})
    return Response.json({json: {metadata: {}}})
  })
  const page = await fetchDocPage(server, url)
  expect(page).toMatchObject({error: '', exactUrl: url, shareUrl: url, publicationKind: 'Agent'})
  expect(page.blocks.map((b) => b.id)).toEqual(['instructions'])
  expect(page.agentCards).toMatchObject([{title: 'tool', kind: 'Tool'}])
  expect(requests.filter((request) => request.pathname === '/api/Query')).toHaveLength(1)
  expect(requests.every((request) => request.origin === server)).toBe(true)
})

test('agent tabs keep their exact address and never contact the runtime while reading', async () => {
  const requests: URL[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const request = new URL(String(input))
    requests.push(request)
    const target = request.searchParams.get('id')
    if (request.pathname === '/api/Resource') return Response.json({json: {type: 'document', document: {
      account: uid, path: target === url ? '/agent' : '/ordinary',
      metadata: {type: target === url ? 'hm://hyper.media/agent' : '', agentServerUrl: runtime},
      content: [{block: {id: 'instructions', type: 'Paragraph', text: 'Read me'}}, embed('tool')],
    }}})
    return Response.json({json: {metadata: {}}})
  })
  for (const agentView of ['sessions', 'triggers', 'memory', 'access', 'settings']) {
    const address = `${url}/:${agentView}`
    const page = await fetchDocPage(server, address)
    expect(page).toMatchObject({error: '', agentHome: url, agentView, exactUrl: address, shareUrl: address, bookmarkUrl: address})
    expect(page.blocks).toEqual([])
    expect(page.agentCards).toEqual([])
  }
  expect((await fetchDocPage(server, `${url}/:sessions?tag=example`)).error).not.toBe('')
  expect((await fetchDocPage(server, `${url}/:sessions#instructions`)).error).not.toBe('')
  expect((await fetchDocPage(server, `hm://${uid}/ordinary/:sessions`)).error).toBe('This address does not point to an agent.')
  expect(requests.every((request) => request.origin === server)).toBe(true)
  expect(requests.filter((request) => request.pathname === '/api/Query')).toHaveLength(0)
})
