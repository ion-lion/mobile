// Run after the web build. The held device request is the host boundary, not the iOS pasteboard.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {readFixture} from '../tools/test-server/read-fixture.ts'
const app = resolve(import.meta.dirname, '..')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(resolve(app, process.env.EXACT2 ?? '../exact', 'scripts/agent.mjs'))
const reads = []
const site = Bun.serve({hostname: '127.0.0.1', port: 0, fetch(req) {
  const url = new URL(req.url)
  reads.push([url.pathname, url.searchParams.get('id')])
  const response = readFixture(url)
  response.headers.set('Access-Control-Allow-Origin', '*')
  return response
}})
const path = '/hm/z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB/bookmark-fixture/'
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
try {
  for (const alias of ['attributes', 'metadata']) {
    reads.length = 0
    const address = `${site.url.origin}${path}:${alias}?tag=%2f&%76=${version}&tag=a+b`
    const s = await open({host: 'web', app, webDist: resolve(app, 'target/web-dist'), url: '/d/' + encodeURIComponent(address), failFetch: 'https:'})
    try {
      await s.clock('settle')
      const {nodes} = await s.tree()
      assert.equal(textOf(nodes, await s.find('attribute-value-0', false, false, nodes)), 'Archived fixture')
      await s.tap('trail-share')
      const asks = (await s.state()).pending.filter(p => p.device?.capability === 'share')
      assert.equal(asks.length, 1)
      assert.equal(asks[0].device.args.text, address)
      assert.equal(asks[0].device.args.url, null)
      assert.deepEqual(reads, [['/api/Resource', `hm://${path.slice(4, -1)}?v=${version}`]])
      console.log(`PASS ${alias}: Share text matched all ${Buffer.byteLength(address)} bytes`)
    } finally { await s.close() }
  }
} finally { await site.stop(true) }
