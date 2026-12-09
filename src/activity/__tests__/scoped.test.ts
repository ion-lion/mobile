import {afterEach, expect, test, spyOn} from 'bun:test'
import {activityFilterResource, loadScopedActivity, scopedRow} from '../scoped'
import {nativeViewHref} from '../../read/ids'
import {bookmarkRecord} from '../../read/bookmarks'

const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const root = `hm://${uid}`
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const stamp = '2026-12-07T23:50:00Z'
const id = {uid, path: ['with#hash'], version, blockRef: 'wanted'}
const author = {metadata: {name: 'Fixture writer'}}

afterEach(() => { if ('mockRestore' in fetch) (fetch as any).mockRestore() })

test('the two root scopes and encoded document paths survive bookmarking and routing', () => {
  for (const [address, scope, filter] of [
    [`${root}/:activity/space`, 'space', `${root}*`],
    [`${root}/:activity`, 'document', root],
    [`${root}/with%23hash/:activity`, 'document', `${root}/with#hash`],
  ]) {
    const saved = bookmarkRecord({url: address!})!
    expect(saved.url).toBe(address!)
    expect(nativeViewHref(saved.url)).toBe(`/scoped-activity/${encodeURIComponent(address!)}?scope=${scope}`)
    expect(activityFilterResource(saved.url)).toBe(filter!)
  }
  expect(activityFilterResource(`${root}/child/:activity/space`)).toBeNull()
})

test('project exact versions, citing blocks, nested comment identity and local day', () => {
  expect(scopedRow({id: 'u', type: 'doc-update', time: stamp, docId: {...id, blockRef: null}, author, document: {metadata: {name: 'A page'}}}, 60)).toMatchObject({
    address: `${root}/with%23hash?v=${version}`, day: '2026-12-08', time: '00:50', actor: 'Fixture writer', title: 'A page',
  })
  expect(scopedRow({id: 'x', type: 'citation', citationType: 'd', source: {id}, time: stamp}, 0)?.address).toBe(`${root}/with%23hash?v=${version}#wanted`)
  expect(scopedRow({id: 'c', type: 'comment', time: stamp, commentId: {uid, path: ['z6ABmJwg73c4Ty']}, comment: {content: [{block: {text: 'First   line'}}, {block: {text: 'Second line'}}]}}, 0)).toMatchObject({thread: `/c/${uid}/z6ABmJwg73c4Ty`, excerpt: 'First line Second line'})
  expect(scopedRow({id: 'u', type: 'doc-update', time: stamp, docId: {uid, path: []}}, 0)).toBeNull()
})

test('the unsigned API gets scope, filter and opaque cursor; empty intermediate pages keep their cursor', async () => {
  const net = spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({json: {events: [], nextPageToken: 'later'}}))
  const request = await loadScopedActivity('https://site.test', `${root}/:activity/space`, 'Comments', 'a+b=', 0, 'visit', 2, 'Fixture space')
  const url = new URL(String(net.mock.calls[0]?.[0]))
  expect(url.href.startsWith('https://site.test/api/ListEvents?')).toBe(true)
  expect(url.searchParams.get('filterEventType')).toBe('["Comment"]')
  expect(url.searchParams.get('filterResource')).toBe(`${root}*`)
  expect(url.searchParams.get('pageToken')).toBe('a+b=')
  expect(url.searchParams.get('currentAccount')).toBeNull()
  expect(request).toMatchObject({rows: [], next: 'later', visit: 'visit', generation: 2, cursor: 'a+b=', error: ''})
  net.mockResolvedValueOnce(Response.json({json: {events: [], nextPageToken: 'later'}}))
  expect(await loadScopedActivity('https://site.test', `${root}/:activity/space`, 'Comments', 'later', 0, 'visit', 2, 'Fixture space')).toMatchObject({error: 'Error loading feed'})
})
