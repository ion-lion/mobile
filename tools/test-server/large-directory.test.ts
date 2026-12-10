import {expect, test} from 'bun:test'
import {directoryPage} from './directory-pages'
import {largeDirectoryRows as rows} from './large-directory'
import {forgetAll, loadDirectory} from '../../src/read/load'

const uid = 'z6MkpjsgA1Dy1iAAgJ3wdthseA2iWdiryFW3FKAY4JemirkW'

function serveDirectory(sent: {rows: number; bytes: number; mode: string}[] = [], documents = rows) {
  const spaceRows = new Map([[uid, documents]])
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/Account') return Response.json({json: {metadata: {name: 'Large space'}}})
      if (url.pathname === '/api/QueryDocuments' && request.method === 'POST') {
        const page = await directoryPage(request, spaceRows)
        const body = JSON.stringify(page)
        sent.push({rows: page.documents?.length ?? 0, bytes: Buffer.byteLength(body), mode: 'paged'})
        return new Response(body, {headers: {'Content-Type': 'application/json'}})
      }
      if (url.pathname !== '/api/Query') return new Response(null, {status: 404})
      const [{space, path, mode}] = JSON.parse(url.searchParams.get('includes') ?? '[]')
      if (space !== uid || !['Children', 'AllDescendants'].includes(mode)) return new Response(null, {status: 400})
      const parent = path.split('/').filter(Boolean)
      const results = documents.filter(
        (row) =>
          row.path.length > parent.length &&
          parent.every((segment, index) => row.path[index] === segment) &&
          (mode === 'AllDescendants' || row.path.length === parent.length + 1),
      )
      const body = JSON.stringify({json: {results}})
      sent.push({rows: results.length, bytes: Buffer.byteLength(body), mode})
      return new Response(body, {headers: {'Content-Type': 'application/json'}})
    },
  })
}

test('a large directory delivers its first level without transferring the entire tree', async () => {
  const sent: {rows: number; bytes: number; mode: string}[] = []
  const server = serveDirectory(sent)
  const origin = `http://127.0.0.1:${server.port}`
  try {
    const directory = await loadDirectory(origin, uid)
    expect(directory.error).toBe('')
    expect(sent.length).toBeGreaterThan(0)
    expect(Math.max(...sent.map((reply) => reply.rows))).toBeLessThanOrEqual(100)
    expect(Math.max(...sent.map((reply) => reply.bytes))).toBeLessThan(256 * 1024)
    expect(directory.items.slice(1).map((item) => item.title).sort()).toEqual(
      Array.from({length: 50}, (_, index) => `Section ${index}`).sort(),
    )
    expect(sent.map((reply) => reply.mode).sort()).toEqual(['Children', 'paged'])
  } finally {
    forgetAll(origin)
    server.stop(true)
  }
})

test('paging appends rows and searching finds a document outside the first page', async () => {
  const server = serveDirectory()
  const origin = `http://127.0.0.1:${server.port}`
  try {
    const first = await loadDirectory(origin, uid)
    expect(first.next).not.toBe('')
    expect(first.items.map((item) => item.title)).not.toContain('Entry 2499')
    const second = await loadDirectory(origin, uid, '', first.next)
    expect(second.items.length).toBeGreaterThan(first.items.length)
    expect(second.items.map((item) => item.id)).toEqual(expect.arrayContaining(first.items.map((item) => item.id)))
    expect(second.items).toContainEqual(expect.objectContaining({title: 'Entry 0', path: 'section-0/unpublished-parent/entry-0'}))
    expect(await loadDirectory(origin, uid, 'try 2499')).toMatchObject({error: '', items: [{title: 'Entry 2499'}]})
    expect(await loadDirectory(origin, uid, 'nothing matches')).toMatchObject({error: '', items: [], next: ''})
  } finally {
    forgetAll(origin)
    server.stop(true)
  }
})


test('a wide flat space stays paged without a full Children read', async () => {
  const sent: {rows: number; bytes: number; mode: string}[] = []
  const server = serveDirectory(sent, rows.map((row) => ({...row, path: [row.path.join('-')]})))
  const origin = `http://127.0.0.1:${server.port}`
  try {
    const first = await loadDirectory(origin, uid)
    expect(first.error).toBe('')
    expect(first.next).not.toBe('')
    expect(first.items).toHaveLength(51)
    expect(sent.map(({mode, rows}) => ({mode, rows}))).toEqual([{mode: 'paged', rows: 50}])
  } finally {
    forgetAll(origin)
    server.stop(true)
  }
})
