import {handleAppPublicationFixture} from './app-publication-fixture'
import {handleContactsFixture} from './contacts-fixture'
import {handleRead14Contact} from './read14-contact'
import {handleProfileFixture} from './profile-fixture'
import {startRead15Fixtures, read15, read15Secondary} from './read15'
import {isBookmarkDocumentFixture, publishReadFixture, queryReadFixture, readFixture} from './read-fixture'
import {readSettingsFixture, settingsControl, settingsHost} from './app-settings-fixture'
import {MOCK_AGENTS_ALT_URL, MOCK_AGENTS_URL} from '../mock-agents/settings'
import {handle as activity} from '../mock-notify/routes'
import {handle as vault} from '../mock-vault/routes'

const UPSTREAM = 'https://hyper.media'
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
}

async function forward(req: Request, target: string): Promise<Response> {
  const outbound = new Headers(req.headers)
  // Bun preserves an explicit Host header; the local origin would select the
  // wrong virtual host at hyper.media (404 instead of the requested document).
  outbound.delete('host')
  const init: RequestInit = {method: req.method, headers: outbound, redirect: 'error'}
  if (req.method !== 'GET' && req.method !== 'HEAD') init.body = await req.arrayBuffer()
  const res = await fetch(target, init)
  const headers = new Headers(res.headers)
  headers.delete('content-encoding')
  headers.delete('content-length')
  return new Response(await res.arrayBuffer(), {status: res.status, headers})
}

let read15Started = false

/**
 * Start the READ15 fixtures on 4791/4792 once. The combined server calls this at boot, so a test that opens a fixture
 * address as its first step (`at "/c/…?bookmarkServer=http://127.0.0.1:4791"`) finds it listening; `/read15/start`
 * calls it too and resets the read-only baseline.
 */
export function startRead15() {
  if (read15Started) return
  startRead15Fixtures()
  read15Started = true
}
let read15Before = [read15.snapshot(), read15Secondary.snapshot()]

let bookmarkInfoReads = 0
let followLink = false

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const directContact = await handleRead14Contact(req, url)
  if (directContact) return directContact
  const contacts = await handleContactsFixture(req, url)
  if (contacts) return contacts
  // Only READ15 binds the two synthetic site origins. Other Exact suites still need just 4790.
  if (req.method === 'POST' && url.pathname === '/read15/start') {
    startRead15()
    read15.clearDirectoryFailure()
    read15Before = [read15.snapshot(), read15Secondary.snapshot()]
    return Response.json({ok: true})
  }
  if (req.method === 'POST' && url.pathname === '/read15/fail-directory-once') {
    read15.failNextDirectory()
    return Response.json({ok: true})
  }
  if (req.method === 'POST' && url.pathname === '/read15/assert-secondary-search') {
    const {query} = await req.json()
    const count = (c: ReturnType<typeof read15.snapshot>) => Object.entries(c.byRequest)
      .filter(([request]) => request.startsWith('GET /api/Search?') && new URLSearchParams(request.split('?')[1]).get('query') === query)
      .reduce((total, [, n]) => total + n, 0)
    const first = count(read15.snapshot()) - count(read15Before[0]!)
    const second = count(read15Secondary.snapshot()) - count(read15Before[1]!)
    return Response.json({first, second}, {status: read15Started && first === 0 && second > 0 ? 200 : 409})
  }
  if (req.method === 'POST' && url.pathname === '/read15/assert-read-only') {
    const counts = [read15.snapshot(), read15Secondary.snapshot()]
    const ok =
      read15Started &&
      counts.some((c, i) => c.get > read15Before[i]!.get) &&
      counts.every(
        (c, i) =>
          c.writes === read15Before[i]!.writes &&
          c.unknown === read15Before[i]!.unknown &&
          c.rejected - read15Before[i]!.rejected === c.injectedFailures - read15Before[i]!.injectedFailures,
      )
    return Response.json({ok, counts}, {status: ok ? 200 : 409})
  }
  if (url.pathname.startsWith('/app-settings-fixture/')) return settingsControl(req, url)
  if (req.method === 'POST' && url.pathname === '/bookmark-fixture/reads') {
    const {reset, expected} = await req.json()
    if (reset) bookmarkInfoReads = 0
    return Response.json({actual: bookmarkInfoReads}, {status: expected === undefined || expected === bookmarkInfoReads ? 200 : 409})
  }
  if (url.pathname === '/api/DocumentInfo' && url.searchParams.get('id')?.endsWith('/bookmark-fixture')) {
    console.log(`bookmark fixture DocumentInfo #${++bookmarkInfoReads}`)
  }
  const apps = await handleAppPublicationFixture(req, url)
  if (apps) return apps
  const profile = await handleProfileFixture(req, url)
  if (profile) return profile
  // Distinct loopback host: leave the existing 127.0.0.1 proxy and package mocks untouched.
  if (url.hostname === 'localhost') {
    if (req.method === 'GET') return readSettingsFixture(url) ?? readFixture(url)
    if (req.method === 'POST' && url.pathname === '/api/message') return settingsHost(req)
    if (req.method === 'POST' && url.pathname === '/api/QueryDocuments') return queryReadFixture(req)
    if (req.method === 'POST' && url.pathname === '/api/ListAccounts') return readFixture(url)
    if (req.method === 'POST' && url.pathname === '/api/PublishBlobs') return publishReadFixture(req)
    return new Response(null, {status: 405})
  }
  // The native runner injects fetch faults only at concrete granted origins.
  // Serve only this synthetic document on 127.0.0.1 as well as localhost.
  if (req.method === 'GET' && isBookmarkDocumentFixture(url)) return readFixture(url)
  for (const handler of [activity, vault]) {
    const res = await handler(req)
    if (res) return res
  }
  // A web page that follows a link to an address that cannot load (page-details' failed followed-link case). The page
  // follows it, as a person's tap would, only once the test has seen it loaded and says so
  // (`request POST "/web-fixture/follow"`); until then it only asks.
  if (req.method === 'GET' && url.pathname === '/web-fixture/link-fails') {
    followLink = false
    return new Response(
      '<!doctype html><title>Link fixture</title><h1>Link fixture</h1><a id="gone" href="https://127.0.0.1:1/gone">Gone</a>' +
        "<script>const ask = setInterval(async () => { const r = await fetch('/web-fixture/follow'); if ((await r.json()).follow) { clearInterval(ask); document.getElementById('gone').click() } }, 100)</script>",
      {headers: {'Content-Type': 'text/html; charset=utf-8'}},
    )
  }
  if (url.pathname === '/web-fixture/follow') {
    if (req.method === 'POST') followLink = true
    return Response.json({follow: followLink})
  }
  if (url.pathname.startsWith('/dev/alternate/')) {
    return forward(req, new URL('/dev/' + url.pathname.slice('/dev/alternate/'.length) + url.search, MOCK_AGENTS_ALT_URL).href)
  }
  if (url.pathname.startsWith('/dev/'))
    return forward(req, MOCK_AGENTS_URL.replace(/\/$/, '') + url.pathname + url.search)
  if (url.pathname === '/hm/api/config') {
    const rewritten = new Request(new URL('/activity/hm/api/config' + url.search, url), req)
    const res = await activity(rewritten)
    if (res) return res
  }
  // Even GET must never proxy a notify endpoint to the hosted service.
  if (url.pathname.startsWith('/hm/api/notify') || url.pathname.startsWith('/hm/api/notifications'))
    return Response.json({error: 'Hosted notify is disabled in tests.'}, {status: 403})
  if ((url.pathname.startsWith('/hm/') || url.pathname.startsWith('/api/')) && req.method === 'GET')
    return forward(req, UPSTREAM + url.pathname + url.search)
  return new Response('not found', {status: 404})
}

/** Combined mock HTTP boundary: the web app runs on a different, dynamically assigned origin. */
export async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: CORS})
  let response: Response
  try {
    response = await route(req)
  } catch {
    response = Response.json({error: 'Test upstream unavailable.'}, {status: 502})
  }
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(CORS)) headers.set(name, value)
  return new Response(response.body, {status: response.status, headers})
}
