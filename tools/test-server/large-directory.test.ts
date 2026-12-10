import {expect, test} from 'bun:test'
import {directoryPage} from './directory-pages'
import {forgetAll, loadDirectory} from '../../src/read/load'

const uid = 'z6MkpjsgA1Dy1iAAgJ3wdthseA2iWdiryFW3FKAY4JemirkW'
const rows = Array.from({length: 2500}, (_, index) => ({
  path: [`section-${Math.floor(index / 50)}`, `entry-${index}`],
  metadata: {name: `Entry ${index}`, summary: 'Synthetic document metadata. '.repeat(68)},
}))
rows.push(
  ...Array.from({length: 50}, (_, index) => ({
    path: [`section-${index}`],
    metadata: {name: `Section ${index}`, summary: ''},
  })),
)

test('a large directory delivers its first level without transferring the entire tree', async () => {
  const sent: {rows: number; bytes: number}[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/Account') return Response.json({json: {metadata: {name: 'Large space'}}})
      if (url.pathname === '/api/QueryDocuments' && request.method === 'POST') {
        const page = await directoryPage(request, uid, rows)
        const body = JSON.stringify(page)
        sent.push({rows: page.documents?.length ?? 0, bytes: Buffer.byteLength(body)})
        return new Response(body, {headers: {'Content-Type': 'application/json'}})
      }
      if (url.pathname !== '/api/Query') return new Response(null, {status: 404})
      const [{space, path, mode}] = JSON.parse(url.searchParams.get('includes') ?? '[]')
      if (space !== uid || !['Children', 'AllDescendants'].includes(mode)) return new Response(null, {status: 400})
      const parent = path.split('/').filter(Boolean)
      const results = rows.filter(
        (row) =>
          row.path.length > parent.length &&
          parent.every((segment, index) => row.path[index] === segment) &&
          (mode === 'AllDescendants' || row.path.length === parent.length + 1),
      )
      const body = JSON.stringify({json: {results}})
      sent.push({rows: results.length, bytes: Buffer.byteLength(body)})
      return new Response(body, {headers: {'Content-Type': 'application/json'}})
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  try {
    const directory = await loadDirectory(origin, uid)
    expect(directory.error).toBe('')
    expect(directory.items.map((item) => item.title)).toContain('Section 0')
    expect(sent.length).toBeGreaterThan(0)
    expect(Math.max(...sent.map((reply) => reply.rows))).toBeLessThanOrEqual(100)
    expect(Math.max(...sent.map((reply) => reply.bytes))).toBeLessThan(256 * 1024)
  } finally {
    forgetAll(origin)
    server.stop(true)
  }
})

test('paging appends rows and searching finds a document outside the first page', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === '/api/Account')
        return Response.json({json: {metadata: {name: 'Large space'}}})
      return Response.json(await directoryPage(request, uid, rows))
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  try {
    const first = await loadDirectory(origin, uid)
    expect(first.next).not.toBe('')
    expect(first.items.map((item) => item.title)).not.toContain('Entry 2499')
    const second = await loadDirectory(origin, uid, '', first.next)
    expect(second.items.length).toBeGreaterThan(first.items.length)
    expect(second.items.map((item) => item.id)).toEqual(expect.arrayContaining(first.items.map((item) => item.id)))
    expect(await loadDirectory(origin, uid, 'try 2499')).toMatchObject({error: '', items: [{title: 'Entry 2499'}]})
    expect(await loadDirectory(origin, uid, 'nothing matches')).toMatchObject({error: '', items: [], next: ''})
  } finally {
    forgetAll(origin)
    server.stop(true)
  }
})
