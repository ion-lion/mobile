import {afterEach, expect, spyOn, test} from 'bun:test'
import {loadPageDetails, orderChanges, pinAddress, shownAddress} from '../page-details'
import {loadInteractions} from '../load'

const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const other = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const server = 'https://details.test'
let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

// Newest first, as ListChanges answers; `c` and `d` are concurrent heads on top of `b`.
const changes = [
  {id: 'd', author: other, deps: ['b'], createTime: '2026-12-04T10:00:00Z'},
  {id: 'c', author: uid, deps: ['b'], createTime: '2026-12-03T10:00:00Z'},
  {id: 'b', author: uid, deps: ['a'], createTime: '2026-12-02T10:00:00Z'},
  {id: 'a', author: uid, deps: [], createTime: '2026-12-01T10:00:00Z'},
]

function transport(opts: {summaryFails?: boolean} = {}) {
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/ListChanges') return Response.json({json: {changes, latestVersion: 'c.d'}})
    if (url.pathname === '/api/InteractionSummary') {
      if (opts.summaryFails) return new Response('down', {status: 500})
      expect(JSON.parse(url.searchParams.get('id')!)).toMatchObject({uid, path: ['notes']})
      return Response.json({json: {citations: 7, comments: 2, changes: 4, children: 0, authorUids: [], blocks: {}}})
    }
    if (url.pathname === '/api/Account') {
      const id = url.searchParams.get('id')
      return Response.json({json: {metadata: {name: id === uid ? 'Ada' : 'Grace'}}})
    }
    return new Response('not found', {status: 404})
  })
}

test('versions are numbered from the first change by their dependencies, then time', () => {
  expect(orderChanges(changes).map((c) => c.id)).toEqual(['a', 'b', 'c', 'd'])
})

test('a pinned version gets its own number and signer; the history strip is newest first', async () => {
  transport()
  const d = await loadPageDetails(server, `${uid}/notes`, 'b')
  expect(d).toMatchObject({number: 2, versions: 4, signer: 'Ada', signerUid: uid, error: ''})
  expect(d.history.map((h) => [h.n, h.id, h.signer])).toEqual([
    [4, 'd', 'Grace'],
    [3, 'c', 'Ada'],
    [2, 'b', 'Ada'],
    [1, 'a', 'Ada'],
  ])
  expect(d.pinUrl).toBe(`${server}/hm/${uid}/notes?v=b`)
  expect(d.pageUrl).toBe(`${server}/hm/${uid}/notes`)
})

test('a compound version counts its newest head and names every distinct head signer', async () => {
  transport()
  const d = await loadPageDetails(server, `${uid}/notes`, 'c.d')
  expect(d.number).toBe(4)
  // Heads c (Ada) and d (Grace): both signed this version, newest first.
  expect(d.signer).toBe('Grace, Ada')
})

test('a view the reader decodes (an encoded App Pages view) gets no pin link', () => {
  const app = `hm://${uid}/notes`
  expect(pinAddress(`${app}/:app/pages`, 'b')).toBe('')
  expect(pinAddress(`${app}/%3Aapp/pages`, 'b')).toBe('')
  expect(pinAddress(`${app}#blk`, 'b')).toBe(`${app}?v=b#blk`)
})

test('Page details never requests the interaction summary: the shared reader answer supplies its counts', async () => {
  transport({summaryFails: true})
  const d = await loadPageDetails(server, `${uid}/notes`, 'b')
  expect(d.number).toBe(2)
  expect(d.error).toBe('')
  const paths = fetchSpy.mock.calls.map(([r]) => new URL(String(r)).pathname)
  expect(paths).not.toContain('/api/InteractionSummary')
})

test('the shared interactions answer: counts and per-block citations, unknown (-1) when the summary fails', async () => {
  transport()
  const ok = await loadInteractions(server, `${uid}/notes`)
  expect(ok).toMatchObject({citations: 7, comments: 2, blocks: [], error: ''})
  fetchSpy.mockRestore()
  transport({summaryFails: true})
  const failed = await loadInteractions(server, `${uid}/notes`)
  expect(failed.citations).toBe(-1)
  expect(failed.comments).toBe(-1)
  expect(failed.error).not.toBe('')
})

test('pinning keeps the block or text range and other qualifiers, and sets only the version', () => {
  const doc = `hm://${uid}/notes`
  expect(pinAddress(`${doc}?v=old#blk[3:9]`, 'b')).toBe(`${doc}?v=b#blk[3:9]`)
  expect(pinAddress(`${doc}#blk`, 'c.d')).toBe(`${doc}?v=c.d#blk`)
  expect(pinAddress(`${doc}?l&panel=comments#blk[0:4]`, 'b')).toBe(`${doc}?v=b&panel=comments#blk[0:4]`)
  expect(pinAddress(doc, 'b')).toBe(`${doc}?v=b`)
})

test('pinning matches v and l by their decoded keys and keeps every other field as written', () => {
  const doc = `hm://${uid}/notes`
  expect(pinAddress(`${doc}?%76=old#blk[3:9]`, 'b')).toBe(`${doc}?v=b#blk[3:9]`)
  expect(pinAddress(`${doc}?v=old&%6c#blk`, 'b')).toBe(`${doc}?v=b#blk`)
  expect(pinAddress(`${doc}?p%61nel=comments&%6C`, 'b')).toBe(`${doc}?v=b&p%61nel=comments`)
})

test('a view has no pinned form, so it gets no pin link', async () => {
  expect(pinAddress(`hm://${uid}/app/:app/pages`, 'b')).toBe('')
  transport()
  const d = await loadPageDetails(server, `${uid}/notes`, 'b', `hm://${uid}/notes/:app/pages`)
  expect(d.address).toBe(`hm://${uid}/notes/:app/pages`)
  expect(d.pinUrl).toBe('')
})

test('the pin link is derived from the exact address the reader opened', async () => {
  transport()
  const d = await loadPageDetails(server, `${uid}/notes`, 'b', `hm://${uid}/notes?v=b#blk[3:9]`)
  expect(d.address).toBe(`hm://${uid}/notes?v=b#blk[3:9]`)
  expect(d.pinUrl).toBe(`${server}/hm/${uid}/notes?v=b#blk[3:9]`)
  const latest = await loadPageDetails(server, `${uid}/notes`, 'c.d', `hm://${uid}/notes#blk`)
  expect(latest.pinUrl).toBe(`${server}/hm/${uid}/notes?v=c.d#blk`)
})


// Ion's review of #13 at 6e986da: the Address row follows the parsed version mode and the version loaded.
test('the Address row: a pinned address as written; one that follows latest shows the loaded version', () => {
  const doc = `hm://${uid}/notes`
  expect(shownAddress(`${doc}?v=a#blk[3:9]`, 'a')).toBe(`${doc}?v=a#blk[3:9]`) // pinned
  expect(shownAddress(`${doc}#blk`, 'c.d')).toBe(`${doc}?v=c.d#blk`) // latest: the loaded version
  expect(shownAddress(`${doc}?v=a&l#blk[0:4]`, 'c.d')).toBe(`${doc}?v=c.d&l#blk[0:4]`) // v + l follows latest
  expect(shownAddress(`${doc}?%76=a&%6c&tag=x#blk`, 'c.d')).toBe(`${doc}?v=c.d&%6c&tag=x#blk`) // encoded keys
  expect(shownAddress(`${doc}?tag=a%2fb&tag=a+b`, 'b')).toBe(`${doc}?v=b&tag=a%2fb&tag=a+b`) // unrelated fields kept as spelled
  expect(shownAddress(`${doc}/:app/pages`, 'b')).toBe(`${doc}/:app/pages`) // a view opens only at latest
})

test('compound "Signed by" says when the loaded history is partial', async () => {
  transport()
  // Head "z" is not in the history: the known signer is not the whole answer.
  const partial = await loadPageDetails(server, `${uid}/notes`, 'c.z')
  expect(partial.signer).toBe('Ada, and signers not in the loaded history')
  const none = await loadPageDetails(server, `${uid}/notes`, 'y.z')
  expect(none.signer).toBe('Not in the loaded history')
  const complete = await loadPageDetails(server, `${uid}/notes`, 'c.d')
  expect(complete.signer).toBe('Grace, Ada')
})
