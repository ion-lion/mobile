import {afterEach, expect, spyOn, test} from 'bun:test'
import {fetchDocPage} from '../load'

const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const v = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const id = `hm://${uid}/bookmark-fixture`
const site = 'https://pinned.example'
let spy: ReturnType<typeof spyOn>
afterEach(() => spy?.mockRestore())

for (const alias of ['attributes', 'metadata']) {
  test(`direct ${alias}: read only the selected site's pin and share the original address`, async () => {
    const address = `${site}/hm/${uid}/bookmark-fixture/:${alias}?tag=%2f&%76=${v}&tag=a+b`
    const reads: string[][] = []
    spy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      reads.push([url.origin, url.pathname, url.searchParams.get('id') ?? ''])
      return Response.json({json: {type: 'document', document: {account: uid, path: '/bookmark-fixture', version: v,
        metadata: {name: 'Archived fixture', nested: {visible: false}}, content: [], authors: []}}})
    })
    const page = await fetchDocPage('https://configured.example', address)
    expect(page.error).toBe('')
    expect(reads).toEqual([[site, '/api/Resource', `${id}?v=${v}`]])
    expect(page).toMatchObject({server: site, version: v, shareUrl: address, shareAsUrl: false, blocks: [], children: [],
      attributeRows: [{key: 'name', value: 'Archived fixture'}, {key: 'nested', value: '{"visible":false}'}]})
  })
}

test('unknown qualifiers never load the body or substitute latest', async () => {
  spy = spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('Unexpected fetch') })
  for (const suffix of ['?sort=desc', '#part', `?v=${v}&l`, '?panel=comments', '/extra']) {
    const address = `${id}/:metadata${suffix}`
    expect(await fetchDocPage(site, address)).toMatchObject({error: expect.stringContaining('cannot'), shareUrl: address, attributeRows: []})
  }
  expect(spy).not.toHaveBeenCalled()
})

test('a different returned revision cannot supply attributes', async () => {
  const address = `${id}/:attributes?v=${v}`
  spy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({json: {type: 'document', document: {
    version: 'latest', metadata: {name: 'Latest fixture'},
  }}}))
  expect(await fetchDocPage(site, address)).toMatchObject({error: expect.stringContaining('version'), shareUrl: address, attributeRows: []})
})
