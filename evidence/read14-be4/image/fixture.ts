// Native counterpart of mobile/.tests/read-image-retry.mjs. Same payloads and URL.
import {existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {readFixture} from '../mobile/tools/test-server/read-fixture.ts'

const uid = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const path = `${uid}/rich-reading?v=${version}`
const imagePath = `/hm/api/image/${version}?size=L`
const png = Bun.file(resolve(import.meta.dirname, '../mobile/assets/icon-1024.png'))
const arm = process.argv[2]
if (!arm || png.size === 0) throw Error('Expected ARM path and original PNG')
const log = (row: object) => console.log(JSON.stringify({time: new Date().toISOString(), ...row}))
const site = Bun.serve({hostname: '127.0.0.1', port: 0, fetch(req) {
  const url = new URL(req.url)
  const target = url.pathname + url.search
  const id = url.searchParams.get('id')
  const available = existsSync(arm)
  const image = url.pathname === `/hm/api/image/${version}`
  const exactImage = target === imagePath
  const document = url.pathname === '/api/Resource' && (id === `hm://${uid}/rich-reading` || id?.startsWith(`hm://${uid}/rich-reading?`))
  const r = exactImage ? new Response(available ? png : 'Not found', {
    status: available ? 200 : 404,
    headers: {'Content-Type': available ? 'image/png' : 'text/plain', 'Cache-Control': 'no-store'},
  }) : readFixture(url)
  r.headers.set('Access-Control-Allow-Origin', '*')
  log({kind: 'request', method: req.method, origin: url.origin, target, id, image, document: !!document, status: r.status, available})
  return r
}})
log({kind: 'ready', address: `http://localhost:${site.port}/hm/${path}`, imagePath, documentId: `hm://${path}`})
