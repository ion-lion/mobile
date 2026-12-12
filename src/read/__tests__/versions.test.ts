import {expect, test} from 'bun:test'
import {hasIndexedVersionRef, loadDocumentVersions, loadVersionPage} from '../versions'

const server = 'https://example.test'
const targetId = 'hm://writer/notes'
function update(n: number, address = targetId) {
  return {
    id: `ref-${n}`,
    type: 'doc-update',
    time: '2026-12-07T08:50:45.810Z',
    docId: {id: address, version: `version-${n}`, latest: true},
    document: {version: `version-${n}`},
    author: {id: {uid: `signer-${n % 2}`}, metadata: {name: n % 2 ? 'Ada' : 'Bo', icon: 'ipfs://avatar'}},
  }
}

test('loads more than eight exact versions in feed order with their publication signers', async () => {
  const request = async (origin: string, endpoint: string, params: Record<string, unknown>) => {
    expect(origin).toBe(server)
    expect(endpoint).toBe('ListEvents')
    expect(params).toMatchObject({filterResource: targetId, filterEventType: ['Ref'], pageSize: 20})
    return params.pageToken === undefined
      ? {events: Array.from({length: 9}, (_, i) => update(10 - i)), nextPageToken: 'older-token'}
      : {events: [update(1)], nextPageToken: ''}
  }
  const first = await loadDocumentVersions(server, targetId, '', request)
  expect(first.rows.map((row) => row.version)).toEqual(Array.from({length: 9}, (_, i) => `version-${10 - i}`))
  expect(first.rows[0]).toMatchObject({refId: 'ref-10', signer: 'signer-0', name: 'Bo', icon: 'ipfs://avatar'})
  expect(first.rows[1]?.name).toBe('Ada')
  const last = await loadDocumentVersions(server, targetId, first.nextPageToken, request)
  expect(last.rows[0]?.version).toBe('version-1')
  expect(last.nextPageToken).toBe('')
})

test('keeps the cursor through a page of non-version or off-target events', async () => {
  const request = async () => ({events: [{type: 'doc-delete'}, update(1, 'hm://writer/elsewhere')], nextPageToken: 'more'})
  expect(await loadDocumentVersions(server, targetId, '', request)).toEqual({rows: [], nextPageToken: 'more'})
})

test('rejects an unreadable page instead of presenting an empty history', async () => {
  await expect(loadDocumentVersions(server, targetId, '', async () => ({events: []}))).rejects.toThrow('unreadable')
})

test('recovery only finds the exact signed Ref, even after another version is published', async () => {
  const ref = (id: string, version: string) => ({id, target: {version: {version}}})
  const newer = ref('another-ref', 'later')
  const sameContentVersion = ref('different-signature', 'restored')
  const request = async (origin: string, endpoint: string, params: Record<string, unknown>) => {
    expect([origin, endpoint, params]).toEqual([server, 'ListRefs', {targetId}])
    return {refs: [newer, sameContentVersion, ref('my-ref', 'restored')]}
  }
  expect(await hasIndexedVersionRef(server, targetId, 'my-ref', 'restored', request)).toBe(true)
  expect(await hasIndexedVersionRef(server, targetId, 'my-ref', 'later', request)).toBe(false)
  expect(await hasIndexedVersionRef(server, targetId, 'my-ref', 'restored', async () => ({refs: [sameContentVersion]}))).toBe(false)
})


test('a list page retains its owner and cursor while deduplicating repeated exact versions', async () => {
  const request = async (_server: string, _key: string, params: Record<string, unknown>) => {
    expect(params.filterResource).toBe('hm://writer/a%20title')
    const first = update(1, String(params.filterResource))
    return {events: [first, {...first, id: 'duplicate-ref'}], nextPageToken: 'second'}
  }
  const page = await loadVersionPage(server, 'writer/a title', 'first', 'visit', request)
  expect(page).toMatchObject({owner: 'visit', cursor: 'first', next: 'second', error: false})
  expect(page.rows).toEqual([{
    version: 'version-1', at: Date.parse('2026-12-07T08:50:45.810Z'), name: 'Ada',
    avatar: `${server}/hm/api/image/avatar?size=S`,
  }])
})

test('a failed version page remains retryable at the same cursor', async () => {
  const request = async () => { throw new Error('offline') }
  expect(await loadVersionPage(server, 'writer/notes', 'older', 'visit', request)).toEqual({
    owner: 'visit', cursor: 'older', next: '', error: true, rows: [],
  })
})
