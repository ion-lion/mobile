import {expect, spyOn, test} from 'bun:test'
import type {Storage, Store} from '../../../app.contract.d.ts'
import {exportSources} from '../export-source'

const server = 'https://export.test'
const revision = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const MiB = 1024 * 1024

test('exports both under-limit attachments and counts distinct unavailable assets', async () => {
  const first = new Uint8Array(17 * MiB).fill(0x61)
  const second = new Uint8Array(17 * MiB).fill(0x92)
  const entries = [
    ['first', 'First file.bin'],
    ['missing', 'Missing.bin'],
    ['second', 'Second file.bin'],
    ['missing', 'Same missing file.bin'],
    ['offline', 'Offline.bin'],
    ['oversized', 'Oversized.bin'],
  ] as const
  const writes = new Map<string, Uint8Array>()
  const requests: string[] = []
  const storage = {fs: {
    async mkdir() {},
    async atomicWriteFile(path: string, data: Uint8Array) { writes.set(path, data) },
    async rm() {},
  }} as unknown as Storage
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path === '/api/Resource') return Response.json({json: {type: 'document', document: {
      version: revision, metadata: {name: 'Field notes'},
      content: entries.map(([asset, name], i) => ({block: {
        id: String(i), type: 'File', link: `ipfs://${asset}`, attributes: {name},
      }})),
    }}})
    requests.push(path)
    if (path === '/ipfs/first') return new Response(first, {headers: {'content-length': String(first.length)}})
    if (path === '/ipfs/second') return new Response(second) // A size header is optional.
    if (path === '/ipfs/offline') throw new Error('Connection failed')
    if (path === '/ipfs/oversized') return new Response(null, {headers: {'content-length': String(32 * MiB + 1)}})
    return new Response(null, {status: 404})
  })
  try {
    const result = await exportSources.readPrepareExport!([server, 'alice', 'page', revision], {} as Store, storage)
    const directory = `app:/tmp/document-export/${result.id}/Field notes`
    expect(writes.has(`${directory}/Second file.bin`)).toBe(true)
    expect(result).toMatchObject({folder: 'Field notes', error: '', missing: 3})
    expect(requests).toEqual(['/ipfs/first', '/ipfs/missing', '/ipfs/second', '/ipfs/offline', '/ipfs/oversized'])
    expect(writes.size).toBe(3)
    expect(Buffer.compare(writes.get(`${directory}/First file.bin`)!, first)).toBe(0)
    expect(Buffer.compare(writes.get(`${directory}/Second file.bin`)!, second)).toBe(0)
    const markdown = new TextDecoder().decode(writes.get(`${directory}/Field notes.md`))
    expect(markdown).toContain('[First file.bin](./First%20file.bin)')
    expect(markdown).toContain('[Second file.bin](./Second%20file.bin)')
    for (const [asset, name] of entries.filter(([asset]) => asset !== 'first' && asset !== 'second')) {
      expect(markdown).toContain(`[${name}](ipfs://${asset})`)
    }
  } finally {
    fetch.mockRestore()
  }
})
