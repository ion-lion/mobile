// Chromium geometry and routing, not a VoiceOver traversal. Run after web-build.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {readFixture} from '../tools/test-server/read-fixture.ts'
const app = resolve(import.meta.dirname, '..')
process.env.EXACT_APP_DIR = app
const {open} = await import(resolve(app, process.env.EXACT2 ?? '../exact', 'scripts/agent.mjs'))
const uid = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const pin = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const reads = []
const site = Bun.serve({port: 0, hostname: '127.0.0.1', fetch(req) {
  const url = new URL(req.url)
  if (url.pathname === '/api/Resource') reads.push(url.searchParams.get('id'))
  const response = readFixture(url)
  response.headers.set('Access-Control-Allow-Origin', '*')
  return response
}})
let s
try {
  const address = `${site.url.origin}/hm/${uid}/rich-reading?v=${pin}`
  s = await open({host:'web', app, size:[375,667], webDist:resolve(app,'target/web-dist'), url:'/d/'+encodeURIComponent(address), failFetch:'https:'})
  await s.clock('settle')
  const layout = await s.carrier.evaluate(`(() => {
    const p = document.querySelector('[data-testid="prose-marks"]')
    p.scrollIntoView({block:'center'})
    const links = [...p.querySelectorAll('a[href], [role="link"]')]
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    const rects = []
    while (walker.nextNode()) {
      const r = document.createRange(); r.selectNodeContents(walker.currentNode)
      for (const {left,right,width} of r.getClientRects()) if(width) rects.push([left,right])
    }
    const bounds = p.getBoundingClientRect()
    return {width:innerWidth, text:p.textContent, labels:links.map(a=>a.getAttribute('aria-label')), bounds:[bounds.left,bounds.right],rects}
  })()`)
  assert.equal(layout.width,375)
  assert.deepEqual(layout.labels,['link','Hypermedia'])
  assert.equal(layout.text,'🌄 North ridge · link · Hypermedia')
  assert.ok(layout.rects.length && layout.rects.every(([l,r])=>l >= Math.max(0,layout.bounds[0])-1 && r <= Math.min(layout.width,layout.bounds[1])+1),JSON.stringify(layout))
  reads.length = 0
  await s.tap('prose-marks-link-3')
  await s.clock('settle')
  assert.ok(reads.includes(`hm://${uid}/future-block?v=${pin}`), JSON.stringify(reads))
  console.log('PASS: one copy of the paragraph, two named links; all text fragments within bounds at measured 375 CSS px. Link requested its pin at the fixture origin.',JSON.stringify(layout))
} finally { try {await s?.close()} finally {await site.stop(true)} }
