import {expect, test} from 'bun:test'
import {decode} from '../../crypto/cbor'
import {prepareWebImport} from '../import-web'
import {createImportSessions} from '../import-session'

const server = 'https://seed.example'

test('web preview goes only to the selected Seed API and resolves links against the final URL', async () => {
  let requests = 0
  const session = createImportSessions({authorize: async () => true, inspect: async () => ({kind: 'free'}),
    publish: async () => {throw new Error('Preview must not publish')}}).open({server, account: 'space', path: [], signer: 'space'})!
  await session.prepare(() => prepareWebImport(server, 'https://source.example/#fragment', async (url, init) => {
    requests++
    expect(url).toBe(`${server}/api/FetchPublicHTML`)
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('error')
    expect(decode(init.body as Uint8Array)).toEqual({url: 'https://source.example/'})
    return Response.json({json: {finalUrl: 'https://redirect.example/blog/page',
      html: '<title>A Page</title><p>Read <a href="about">more</a>.</p><script>hidden</script>'}})
  }))
  const state = session.snapshot()
  expect(state.phase).toBe('preview')
  if (state.phase !== 'preview') throw new Error('Missing preview')
  expect(session.sheet().sourceName).toBe('https://redirect.example/blog/page')
  expect(session.sheet().rows).toEqual([{title: 'A Page', path: '/a-page', overwrite: false}])
  expect(JSON.stringify(state.plan.ready[0]!.blocks)).toContain('https://redirect.example/blog/about')
  expect(JSON.stringify(state.plan.ready[0]!.blocks)).not.toContain('hidden')
  expect(requests).toBe(1)
})

test('web preview rejects unsafe input, unavailable API and invalid final URL without a direct fetch', async () => {
  const noRequest = async () => {throw new Error('Unexpected request')}
  await expect(prepareWebImport(server, 'file:///etc/hosts', noRequest)).rejects.toThrow('HTTP or HTTPS URL')
  await expect(prepareWebImport('https://seed.example/path', 'https://source.example', noRequest)).rejects.toThrow('server origin')
  for (const status of [401, 501]) {
    const urls: string[] = []
    await expect(prepareWebImport(server, 'https://source.example', async (url) => {
      urls.push(url)
      return new Response(null, {status})
    })).rejects.toThrow(`HTTP ${status}`)
    expect(urls).toEqual([`${server}/api/FetchPublicHTML`])
  }
  await expect(prepareWebImport(server, 'https://source.example', async () => Response.json({
    json: {finalUrl: 'javascript:alert(1)', html: '<p>Invalid response</p>'},
  }))).rejects.toThrow('HTTP or HTTPS URL')
})
