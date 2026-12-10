// ./dev exact.mjs web-build && ./dev .tests/read-image-retry.mjs
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {readFixture} from '../tools/test-server/read-fixture.ts'

const app = resolve(import.meta.dirname, '..')
process.env.EXACT_APP_DIR = app
const {open} = await import(resolve(app, process.env.EXACT2 ?? '../exact', 'scripts/agent.mjs'))
const uid = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const path = `${uid}/rich-reading?v=${version}`
const imagePath = `/hm/api/image/${version}?size=L`
const attempts = []
let available = false, documentReads = 0
const site = Bun.serve({hostname: '127.0.0.1', port: 0, fetch(req) {
  const url = new URL(req.url)
  if (url.pathname + url.search === imagePath) {
    const status = available ? 200 : 404
    attempts.push([req.method, status])
    return new Response(available ? Bun.file(resolve(app, 'assets/icon-1024.png')) : 'Not found', {
      status, headers: {'Content-Type': available ? 'image/png' : 'text/plain', 'Cache-Control': 'no-store'},
    })
  }
  if (url.pathname === '/api/Resource' && url.searchParams.get('id') === `hm://${path}`) documentReads++
  const response = readFixture(url)
  response.headers.set('Access-Control-Allow-Origin', '*')
  return response
}})

async function until(description, check) {
  const end = Date.now() + 5000
  while (!await check()) {
    assert.ok(Date.now() < end, `Timed out waiting for ${description}; image requests: ${JSON.stringify(attempts)}`)
    await Bun.sleep(50)
  }
}

let session
try {
  session = await open({host: 'web', app, webDist: resolve(app, 'target/web-dist'), failFetch: 'https:',
    url: '/d/' + encodeURIComponent(`${site.url.origin}/hm/${path}`)})
  await session.clock('settle')
  const dom = expr => session.carrier.evaluate(expr)
  const hasText = text => dom(`document.body.innerText.includes(${JSON.stringify(text)})`)
  const retry = 'image-retry-image'
  const retryLabel = () => dom(`document.querySelector('[data-testid="${retry}"]')?.getAttribute('aria-label') ?? null`)
  const caption = 'North ridge at sunrise'
  const label = "Couldn't load this image."
  await until('image error and Retry', async () => await hasText(label) && await retryLabel() === 'Retry image: Ridge photograph')
  assert.ok(await hasText(caption))
  assert.deepEqual(attempts, [['GET', 404]])

  available = true
  await session.tap(retry)
  const src = site.url.origin + imagePath
  await until('decoded image at the original site', () => dom(`Array.from(document.images).some(i => i.currentSrc === ${JSON.stringify(src)} && i.complete && i.naturalWidth === 1024)`))
  assert.ok(await hasText(caption))
  assert.equal(await hasText(label), false)
  assert.equal(await retryLabel(), null)
  assert.deepEqual(attempts, [['GET', 404], ['GET', 200]])
  assert.equal(documentReads, 1, 'Retry must not reload the document')
  console.log('PASS: scoped image returned 404; Retry decoded the 200 PNG at the same URL. Caption retained; one document read.')
} finally {
  try { await session?.close() } finally { await site.stop(true) }
}
