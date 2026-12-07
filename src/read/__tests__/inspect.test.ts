import {afterEach, expect, spyOn, test} from 'bun:test'
import {loadInspect} from '../inspect'

const server = 'https://chosen.test:8443'
const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const author = 'z6MkpVa5nMUR5ZaUEyV1SE48KTNbwTuHRd83RwLgMKc4nGU3'
const signedId = `${author}/z6KmsxQDfzDCeW`
const home = `hm://${uid}`,
  doc = home + '/article',
  comment = `hm://${signedId}`
const v = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const v2 = 'bafyreidvpdmrexn2bhhuyys2ha4qtmfmvk75dqyw3r2mzvevnealg44vre'
const genesis = 'bafyreib3jcet6von26rnxs2ofxmh23narhgp7nyx722wsfmt2dtxszzxje'
const future = 'bafyreib5nekwlabmqi2v2a2nk2wr7jnh2wwl5ydnq4r5qodxeyur6c3hbe'
const base58v = 'zdpuB3EqYVZAsZsYX5XywjfhMeHSs1FoJgYJtywiQ4EvozfaU'
const focus = {id: signedId, author, targetAccount: uid, targetPath: '/article', version: v, content: []}

function idOf(id: string, version: string) {
  const [uid, ...path] = id.slice(5).split('/')
  return {uid, path, id, version: version || null, latest: !version}
}
function resource(id = doc, version = v) {
  const address = idOf(id, version)
  return {
    type: 'document',
    id: address,
    document: {
      account: address.uid,
      path: address.path.map((p) => '/' + decodeURIComponent(p)).join(''),
      version,
      genesis,
      metadata: {name: 'Focused'},
    },
  }
}
function focused(version = '') {
  return {type: 'comment', id: idOf(comment, version), comment: focus}
}
let restore: (() => void) | undefined
afterEach(() => {
  restore?.()
  restore = undefined
})
function serve(handler: (key: string, params: URLSearchParams) => any) {
  const calls: string[] = []
  const spy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const u = new URL(String(input))
    calls.push(u.pathname)
    expect(u.origin).toBe(server)
    expect(init).toMatchObject({method: 'GET', redirect: 'error', credentials: 'omit'})
    const answer = handler(u.pathname.replace('/api/', ''), u.searchParams)
    return answer instanceof Response ? answer : Response.json({json: answer})
  })
  restore = () => spy.mockRestore()
  return calls
}
const inspect = (tab: string, kind = 'document', target = doc, version = v) =>
  loadInspect(server, kind, target, version, tab, 42)

test('document JSON is the pinned body, not its envelope; head order and multibase do not affect identity', async () => {
  const pin = `${v2}.${base58v}`,
    res = resource(doc, `${v}.${v2}`)
  serve((key, params) => {
    expect(key).toBe('Resource')
    expect(params.get('id')).toBe(`${doc}?v=${pin}`)
    return res
  })
  const result = await inspect('Document', 'document', doc, pin)
  expect(result).toMatchObject({visit: 42, error: '', unavailable: false, rows: []})
  expect(JSON.parse(result.json)).toEqual(res.document)
  expect(result.cids).toEqual([v, v2, genesis])
})

test('encoded document path is compared with the returned document path and wire ID', async () => {
  const id = home + '/a%20b'
  serve(() => resource(id))
  expect((await inspect('Document', 'document', id)).error).toBe('')
})

test('redirects, unverified addresses, missing pins and version substitutions never return a body or read a relation', async () => {
  const res = resource()
  const answers = [
    Response.redirect('https://elsewhere.test/'),
    {type: 'redirect', redirectTarget: home},
    {type: 'not-found'},
    {...res, id: undefined},
    {...res, id: idOf(home, v)},
    {...res, id: {...res.id, version: v2}},
    {...res, document: {...res.document, account: author}},
    {...res, document: {...res.document, path: ''}},
    {...res, document: {...res.document, version: v2}},
  ]
  const calls = serve(() => answers.shift())
  const count = answers.length
  for (let i = 0; i < count; i++) {
    const result = await inspect('Changes')
    expect(result.error).not.toBe('')
    expect(result).toMatchObject({json: '', rows: [], cids: [], visit: 42})
  }
  expect((await inspect('Document', 'document', doc, '')).error).not.toBe('')
  expect((await inspect('Document', 'document', `${doc}?v=${v2}`, v)).error).not.toBe('')
  expect(calls).toEqual(Array(count).fill('/api/Resource'))
})

test('profile is the viewed home at its supplied version and never Account or an active identity', async () => {
  const calls = serve((key, params) => {
    expect(params.get('id')).toBe(`${home}?v=${v}`)
    return resource(home)
  })
  expect(JSON.parse((await inspect('Document', 'profile', home)).json).account).toBe(uid)
  expect((await inspect('Document', 'profile', doc)).error).not.toBe('')
  expect(calls).toEqual(['/api/Resource'])
})

test('canonical, mobile route and parent-qualified comment links all read only the signed ID', async () => {
  const calls = serve((key, params) => {
    expect(params.get('id')).toBe(`${comment}?v=${v}`)
    return focused(v)
  })
  for (const target of [comment, `/c/${signedId}`, `${doc}/:comments/${signedId}?v=${v}`]) {
    const result = await inspect('Document', 'comment', target)
    expect(JSON.parse(result.json)).toEqual(focus)
  }
  expect(calls).toEqual(Array(3).fill('/api/Resource'))
})

test('a wrong comment, edit, target document or parent body never stands in for the focused comment', async () => {
  const r = focused(v)
  const answers = [
    resource(),
    {...r, comment: {...focus, id: 'another/reply'}},
    {...r, comment: {...focus, version: v2}},
    {...r, comment: {...focus, targetAccount: author}},
  ]
  const calls = serve(() => answers.shift())
  for (let i = 0; i < 4; i++) {
    const result = await inspect('Document', 'comment', `${doc}/:comments/${signedId}`)
    expect(result.error).not.toBe('')
    expect(result.json).toBe('')
  }
  expect(calls).toEqual(Array(4).fill('/api/Resource'))
})

for (const tab of ['Changes', 'Graph'])
  test(`${tab}: traverse both inspected heads, excluding a newer merge and its CID`, async () => {
    const version = `${v}.${v2}`
    serve((key, params) => {
      if (key === 'Resource') return resource(doc, version)
      expect(key).toBe('ListChanges')
      expect(params.get('targetId')).toBe(`${doc}?v=${version}`)
      return {
        latestVersion: future,
        changes: [
          {id: future, deps: [v, v2]},
          {id: v2, author, deps: [genesis]},
          {id: genesis, deps: []},
          {id: v, deps: [genesis]},
        ],
      }
    })
    const result = await inspect(tab, 'document', doc, version)
    expect(result.error).toBe('')
    expect(result.json).toBe('')
    expect(result.rows.map((r) => r.cid)).toEqual([v2, genesis, v])
    expect(result.cids).not.toContain(future)
    expect(result.rows[0]).toMatchObject({version: v2, deps: [genesis], subtitle: author})
  })

test('missing head, missing ancestor, omitted deps, conflicting roots and cycles fail closed', async () => {
  const changes = [
    [{id: future, deps: []}],
    [{id: v, deps: [genesis]}],
    [{id: v}],
    [{id: v, deps: []}],
    [{id: v, deps: [v]}],
  ]
  serve((key) => (key === 'Resource' ? resource() : {latestVersion: future, changes: changes.shift()}))
  const count = changes.length
  for (let i = 0; i < count; i++) {
    const result = await inspect('Graph')
    expect(result.error).toContain('complete history')
    expect(result.rows).toEqual([])
    expect(result.cids).toEqual([])
  }
})

test('relations use their public query encodings and keep only the selected collection', async () => {
  let tab = ''
  const calls = serve((key, p) => {
    if (key === 'Resource') return resource(home)
    switch (tab) {
      case 'Children':
        expect(key).toBe('Query')
        expect(JSON.parse(p.get('includes')!)).toEqual([{space: uid, path: '', mode: 'Children'}])
        return {results: [{metadata: {name: 'Child'}, id: idOf(doc, v), version: v}]}
      case 'Comments':
        expect(key).toBe('ListComments')
        expect(JSON.parse(p.get('targetId')!).uid).toBe(uid)
        return {comments: [focus], authors: {}}
      case 'Authored':
        expect(key).toBe('ListCommentsByAuthor')
        expect(JSON.parse(p.get('authorId')!).uid).toBe(uid)
        return {comments: [focus]}
      case 'Citations':
        expect(key).toBe('ListCitations')
        expect(p.get('targetId')).toBe(home)
        return {citations: [{source: doc, sourceBlob: {cid: v}}]}
      case 'Capabilities':
        expect(key).toBe('ListCapabilities')
        expect(p.get('targetId')).toBe(home)
        return {capabilities: [{id: v, role: 'WRITER', delegate: author, path: '/a', label: 'A'}]}
      case 'Contacts':
        expect(key).toBe('AccountContacts')
        expect(p.get('__value')).toBe(uid)
        return [{id: v, subject: author, name: 'A'}]
    }
  })
  for (tab of ['Children', 'Comments', 'Authored', 'Citations', 'Capabilities', 'Contacts']) {
    const result = await inspect(tab, 'profile', home)
    expect(result.error).toBe('')
    expect(result.json).toBe('')
    expect(result.rows.length).toBe(1)
    expect(result.rows[0]!.cid).toBe(v)
    expect(result.cids).toContain(v)
  }
  expect(calls.length).toBe(12)
})

test('comment replies exclude the root, siblings and unrelated threads; history is inapplicable', async () => {
  const calls = serve((key, p) => {
    if (key === 'Resource') return focused()
    expect(JSON.parse(p.get('targetId')!).id).toBe(doc)
    return {
      comments: [
        {...focus, id: 'grandchild', replyParent: 'child'},
        {...focus, id: 'child', replyParent: signedId},
        focus,
        {...focus, id: 'root'},
      ],
    }
  })
  const r = await inspect('Comments', 'comment', comment, '')
  expect(r.rows.map((r) => r.title)).toEqual(['grandchild', 'child'])
  expect((await inspect('Graph', 'comment', comment, '')).unavailable).toBe(true)
  expect(calls).toEqual(['/api/Resource', '/api/ListComments'])
})

test('an empty collection, a failed collection, and an inapplicable tab are distinct', async () => {
  const answers = [{citations: []}, {}, new Response('', {status: 500})]
  serve((key) => (key === 'Resource' ? resource() : answers.shift()))
  expect(await inspect('Citations')).toMatchObject({error: '', unavailable: false, rows: [], json: ''})
  expect((await inspect('Citations')).error).not.toBe('')
  expect((await inspect('Citations')).error).toContain('500')
  expect(await inspect('Authored')).toMatchObject({error: '', unavailable: true})
})

test('object reads accept only a raw CID and return same-origin DAG-JSON and validated links', async () => {
  const value = {
    link: {'/': v2},
    image: `ipfs://${genesis}`,
    linkAgain: `hm://${uid}?v=${v2}.${v}`,
    invalid: 'bafynotvalid',
    html: '<html>text</html>',
  }
  const calls = serve((key, p) => {
    expect(key).toBe('GetCID')
    expect(p.get('cid')).toBe(future)
    return {value}
  })
  const result = await inspect('Document', 'object', future, '')
  expect(JSON.parse(result.json)).toEqual(value)
  expect(result.cids).toEqual([v2, genesis, v])
  for (const bad of ['ipfs://' + v, `https://other.test/${v}`, `${v}.${v2}`, 'bafynotvalid'])
    expect(await inspect('Document', 'object', bad, '')).toMatchObject({
      error: "Couldn't load this object.",
      json: '',
      cids: [],
    })
  expect(calls).toEqual(['/api/GetCID'])
})

test('object decode failures expose no previous JSON or CID links', async () => {
  const answers = [{}, new Response('<html>missing</html>'), new Response('', {status: 404})]
  serve(() => answers.shift())
  for (let i = 0; i < 3; i++)
    expect(await inspect('Document', 'object', v, '')).toEqual({
      visit: 42,
      error: "Couldn't load this object.",
      unavailable: false,
      json: '',
      cids: [],
      rows: [],
    })
})
