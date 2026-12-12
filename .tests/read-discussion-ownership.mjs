// Build: EXACT_APP_DIR="$PWD" ./dev "$EXACT2/host/web/build.mjs" mobile-web (set EXACT_WEB_DIST for both steps).
// Run ./dev .tests/read-discussion-ownership.mjs [covered|late|aba|failed|redirect|origin|compose].
// No argument runs every mode. Signed fixture comments are accepted only on loopback.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

const modes = ['covered', 'late', 'aba', 'failed', 'redirect', 'origin', 'compose']
const mode = process.argv[2]
assert.ok(!mode || modes.includes(mode), `Expected one of: ${modes.join(', ')}`)
const app = resolve(import.meta.dirname, '..')
const exact = resolve(app, process.env.EXACT2 ?? '../exact')
process.env.EXACT_APP_DIR = app
const {open, textOf} = await import(resolve(exact, 'scripts/agent.mjs'))
const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const ref = `${uid}/discussion-ownership`
const version = 'bafy2bzacea5urj2exshdxb3hkpyhps3lfxgrobjv3twllfb3sv5hobveevxgu'
const rootText = 'A settled discussion row'
const otherText = 'B settled discussion row'
const replyText = 'A successful reply that finished after Back'
const refused = 'Fixture rejected the reply'
const comment = (id, text, time) => ({id: `${uid}/${id}`, version, author: uid,
  targetAccount: uid, targetPath: '/discussion-ownership', createTime: time,
  content: [{block: {id: 'b', type: 'Paragraph', text}}]})
const headers = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type'}
const json = (value) => Response.json({json: value}, {headers})

function gateway(row, post, holdListing) {
  const root = comment('root', row, 1000)
  const comments = [root]
  let lists = 0
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
    if (req.method === 'OPTIONS') return new Response(null, {headers})
    const url = new URL(req.url)
    switch (url.pathname) {
      case '/hm/api/config':
        return Response.json({registeredAccountUid: uid}, {headers})
      case '/api/ListComments':
        assert.equal(JSON.parse(url.searchParams.get('targetId')).id, `hm://${ref}`)
        lists++
        if (holdListing) await holdListing
        return json({comments})
      case '/api/ResourceMetadata':
        return json({metadata: {name: 'Fixture document'}})
      case '/api/Resource':
        if (url.searchParams.get('id') === `hm://${root.id}`) return json({type: 'comment', comment: root})
        return json({type: 'document', document: {version, metadata: {name: 'Fixture document'}, content: []}})
      case '/api/PublishBlobs':
        assert.ok(post, 'read-only fixture must not get a publish')
        return post(req, comments, root)
      default:
        return json({})
    }
  }})
  return {origin: server.url.origin, get lists() { return lists }, stop: () => server.stop(true)}
}

const scopedList = (origin) => `/comments/${encodeURIComponent(ref)}?bookmarkServer=${encodeURIComponent(origin)}`

async function run(which) {
  const posting = ['late', 'aba', 'failed', 'redirect', 'compose'].includes(which)
  const sent = Promise.withResolvers()
  const release = Promise.withResolvers()
  // Count even a preflight. Neither local fixture stores or forwards the request body.
  let redirectRequests = 0
  const destination = which === 'redirect' ? Bun.serve({hostname: '127.0.0.1', port: 0,
    fetch() { redirectRequests++; return new Response(null, {status: 204, headers}) },
  }) : null
  let publishes = 0
  const a = gateway(rootText, posting ? async (req, comments, root) => {
    publishes++
    assert.equal(req.method, 'POST')
    assert.equal(req.headers.get('content-type'), 'application/cbor')
    assert.ok((await req.arrayBuffer()).byteLength > 0)
    sent.resolve()
    await release.promise
    if (destination) return new Response(null, {status: 307, headers: {...headers, Location: `${destination.url.origin}/unused`}})
    if (which === 'failed') return Response.json({error: refused}, {status: 422, headers})
    comments.push({...comment('reply', replyText, 2000), threadRoot: root.id, replyParent: root.id})
    return json({})
  } : null)
  const waitSent = async () => {
    const timeout = AbortSignal.timeout(5000)
    await Promise.race([sent.promise, new Promise((_, reject) => timeout.addEventListener('abort',
      () => reject(new Error('loopback publish never started')), {once: true}))])
  }
  let s, b
  const settle = () => s.clock('settle')
  const tap = async id => { await s.tap(id); await settle() }
  const state = () => s.state()
  const readTop = async () => (await state()).slots.nav.tabs.find(t => t.name === 'read').stack.at(-1).id
  const contextOrigin = async () => (await state()).derives.readContextServer
  const find = async (id) => {
    const {nodes} = await s.tree()
    return {nodes, node: await s.find(id, true, true, nodes)}
  }
  const text = async (id) => {
    const {nodes, node} = await find(id)
    return textOf(nodes, node)
  }
  const composer = () => text('reply-composer')
  const sendDisabled = async () => (await find('reply-send')).node.props.disabled === true
  const list = (id) => `document.getElementById(${JSON.stringify(`all-${id}`)})`
  // Covered panes don't contribute visible text; inspect the actual mounted list node.
  const listText = (id) => s.carrier.evaluate(`${list(id)}?.textContent ?? null`)
  const rows = async (id, expected, foreign) => {
    const content = await listText(id)
    assert.notEqual(content, null, `Discussion ${id} is still mounted`)
    assert.ok(content.includes(expected), `Discussion ${id} should retain ${expected}; got ${JSON.stringify(content)}`)
    assert.ok(!content.includes(foreign), `Discussion ${id} leaked ${foreign}`)
  }
  const openThread = async (expected) => {
    await s.tap('all-thread-0')
    await settle()
    assert.equal(await text('thread-root'), expected)
  }
  try {
    s = await open({host: 'web', app, url: scopedList(a.origin),
      storage: `discussion-ownership-${which}-${process.pid}`, failFetch: 'https:'})
    await settle()
    assert.equal(await text('all-title'), '1 comment')
    if (posting) {
      // Identity is a sheet in the Seed Browser: open it over the discussion.
      await s.type('app', '/me')
      await settle()
      // The read route cannot authorize writes: select the loopback fixture in Me.
      await tap('me-server')
      await s.type('me-server-input', a.origin)
      await tap('me-server-connect')
      assert.equal((await state()).slots.server, a.origin)
      await s.back()
      await settle()
      await tap('me-import')
      await s.type('me-import-text', 'legal winner thank year wave sausage worth useful legal winner thank yellow')
      await settle()
      await tap('me-import-save')
      // Done closes the Identity sheet back to the discussion under it.
      await tap('me-done')
    }
    const discussion = await readTop()
    await rows(discussion, rootText, otherText)
    const listCalls = a.lists
    if (which === 'origin') {
      b = gateway(otherText, null, release.promise)
      await s.carrier.evaluate(`globalThis.ownershipListA = ${list(discussion)}`)
      // Deliver the scoped path to the app's navigation root, not to the browser URL bar.
      await s.type('app', scopedList(b.origin))
      await rows(discussion, rootText, otherText)
      assert.equal(await s.carrier.evaluate(`!!${list(discussion)}?.querySelector('progress,[role="progressbar"]')`), false)
      assert.equal(await text('all-title'), 'Discussion', 'B cannot borrow A’s result before B settles')
      release.resolve()
      await settle()
      const discussionB = await readTop()
      assert.notEqual(discussionB, discussion, 'B pushes a route over the mounted A list')
      assert.equal(await contextOrigin(), b.origin)
      assert.ok(b.lists > 0, 'B served ListComments for the same target')
      await rows(discussionB, otherText, rootText)
      await rows(discussion, rootText, otherText)
      await openThread(otherText)
      assert.equal(await contextOrigin(), b.origin)
      await rows(discussionB, otherText, rootText)
      await rows(discussion, rootText, otherText)
      assert.equal(await s.carrier.evaluate(`${list(discussion)} === globalThis.ownershipListA`), true,
        'the A assertions inspected the same mounted list after B settled and was covered')
      assert.equal(a.lists, listCalls, 'covering A must not refetch its rows')
    } else if (which === 'compose') {
      const composeAt = (origin) => s.type('app', scopedList(origin).replace('/comments/', '/compose/'))
      await composeAt(a.origin)
      await settle()
      await s.type('compose-text', 'Draft for A')
      await s.tap('compose-post')
      await waitSent()
      b = gateway(otherText)
      await composeAt(b.origin)
      assert.equal(await contextOrigin(), b.origin)
      assert.equal(await text('compose-text'), '', 'B does not inherit A’s draft')
      await s.type('compose-text', 'Draft for B')
      const pane = await readTop()
      release.resolve()
      await settle()
      assert.equal((await state()).slots.discussPosted.ok, true)
      assert.equal(publishes, 1)
      assert.equal(await readTop(), pane, 'late compose success does not navigate')
      assert.equal(await text('compose-text'), 'Draft for B')
      await s.back()
      await settle()
      assert.equal(await contextOrigin(), a.origin)
      assert.equal(await text('compose-text'), '', 'only the submitted A draft was retired')
    } else {
      await openThread(rootText)
      if (!posting) {
        await rows(discussion, rootText, otherText)
        assert.equal(a.lists, listCalls + 1, 'the new thread visit reads its own rows once')
        console.log(JSON.stringify({listId: `all-${discussion}`, covered: await listText(discussion), listCallsBefore: listCalls, listCallsAfter: a.lists}))
        return
      }
      const thread = await readTop()
      await s.type('reply-composer', replyText)
      assert.equal(await composer(), replyText)
      await s.tap('reply-send')
      await waitSent()
      assert.equal(await sendDisabled(), true, 'Send is disabled while the response is held')
      // Do not settle while the POST is held: settle waits for outstanding data.
      if (which === 'aba') {
        await s.type('reply-composer', 'Edited reply')
        assert.equal(await composer(), 'Edited reply', 'pending draft changed to B')
        await s.type('reply-composer', replyText)
        assert.equal(await composer(), replyText, 'pending draft returned to A with a newer edit')
      }
      if (which === 'late') await s.back()
      const expectedTop = which === 'late' ? discussion : thread
      assert.equal(await readTop(), expectedTop, 'expected route is active before releasing the POST')
      release.resolve()
      await settle()
      assert.equal(await readTop(), expectedTop, 'completion did not navigate')
      const {ok, error} = (await state()).slots.discussPosted
      const rejected = which === 'failed' || which === 'redirect'
      assert.equal(ok, !rejected, `unexpected publish result: ${error}`)
      assert.equal(publishes, 1, 'exactly one loopback POST')
      if (rejected) {
        if (destination) assert.equal(redirectRequests, 0, 'no request reached the redirect destination')
        else assert.ok(error.includes(refused), 'the result is the deliberate HTTP refusal')
        assert.ok(error && (await text('compose-error')).includes(error), 'the thread shows the publish error')
        assert.equal(await composer(), replyText, 'failed publish retains the unsent draft')
        assert.equal(await sendDisabled(), false, 'failed draft can be retried')
        await s.back()
        await settle()
        assert.equal(await text('all-title'), '1 comment', 'failure adds no comment')
      } else {
        if (which === 'late') {
          assert.equal(await text('all-title'), '2 comments', 'late success refreshes the same list')
          await openThread(rootText)
        }
        assert.equal(await text('thread-reply-1'), replyText)
        assert.equal(await composer(), which === 'aba' ? replyText : '',
          which === 'aba' ? 'success preserved the newer ABA draft' : 'success cleaned the unchanged draft')
        assert.equal(await sendDisabled(), which === 'late',
          which === 'late' ? 'Send stays disabled after cleanup' : 'the newer draft is sendable')
      }
    }
  } finally {
    release.resolve()
    try { await s?.close() } finally { a.stop(); b?.stop(); destination?.stop(true) }
  }
}

for (const which of mode ? [mode] : modes) {
  await run(which)
  console.log(`PASS: ${which}`)
}
