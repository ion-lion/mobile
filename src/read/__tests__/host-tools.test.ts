import {afterEach, expect, mock, test} from 'bun:test'
import {base58btc} from 'multiformats/bases/base58'
import {CID} from 'multiformats/cid'
import {canWriteHost, hostToolRefs, loadHostTool, loadHostTools, openToolHost, type HostToolRead} from '../host-tools'

const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const external = 'z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK'
const v1 = 'bafyreibd7elom67uvtubytufovcre4ara43dyz7ijhmy4dgeqbfng24cmq'
const v2 = 'bafyreih2wire7gxfpoqwxfelop6lkd7b6c5n2t6w4a23tfpzpmgs3vnzym'
const server = 'https://seed.example'
const host = `${uid}/apps/host`
const toolType = 'hm://hyper.media/tool'
const pageType = 'hm://hyper.media/page'
const url = (name: string, version?: string) => `hm://${host}/${name}${version ? `?v=${version}` : ''}`
const card = (link: string, view = 'Card', type = 'Embed') => ({
  block: {id: 'block123', type, link, attributes: {view}},
})
const tool = (ref: string, name: string, version = v1) => ({
  ref,
  doc: {version, metadata: {type: toolType, name, summary: `${name} description`}},
})
const child = (path: string[], type = toolType, account = uid) => ({
  id: {uid: account, path, version: v1},
  metadata: {type, name: 'Child', summary: 'Child description'},
})
const childPath = ['apps', 'host']
const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function directory(response: Response) {
  const fetch = mock(async (_input: string) => response)
  globalThis.fetch = fetch as unknown as typeof globalThis.fetch
  return fetch
}

test('reads only top-level card embeds and preserves the first exact address for each identity', () => {
  const first = `https://gateway.example/hm/${host}/local%2Dtool?v=${v1}`
  const outside = `hm://${external}/tools/lookup?v=${v2}&l`
  expect(
    hostToolRefs([
      card(first),
      card(url('local-tool', v2)),
      card(url('text-embed'), 'Content'),
      card(url('not-embed'), 'Card', 'Paragraph'),
      {...card(url('not-card'), 'Content'), children: [card(url('nested'))]},
      card(`${url('block-link')}#block123`),
      card(`hm://${uid}`),
      card('https://example.com/an-ordinary-link'),
      card(outside),
      null,
    ]),
  ).toEqual([first, outside])
  expect(hostToolRefs(undefined)).toEqual([])
})

test('signed order wins, only verified tools or unresolved declarations are listed, and directory only adds direct public tools', async () => {
  const pinned = url('local', v1)
  const broken = url('broken', v1)
  const outside = `https://gateway.example/hm/${external}/tools/lookup?v=${v2}&l`
  const stray = child([...childPath, 'unlisted'])
  const fetch = directory(
    Response.json({
      json: {
        results: [
          stray,
          stray,
          child([...childPath, 'local']),
          child([...childPath, 'broken']),
          child([...childPath, 'page'], pageType),
          child([...childPath, 'group', 'deep']),
          child([...childPath, 'external'], toolType, external),
          child(['apps', 'host-sibling', 'not-a-child']),
          {...child([...childPath, 'private']), visibility: 'PRIVATE'},
        ],
      },
    }),
  )
  const read = mock<HostToolRead>(async (source, ref, version) => {
    if (ref === `${host}/local`) return tool(ref, version ? 'Pinned name' : 'New name', version ?? v2)
    if (ref === `${host}/page`) return {ref, doc: {metadata: {type: pageType}}}
    if (ref === `${external}/tools/lookup` && source === 'https://gateway.example' && version === undefined)
      return tool(ref, 'Lookup')
    if (ref === `${external}/tools`) return {ref, doc: {metadata: {type: 'hm://hyper.media/app', name: 'Tools app'}}}
    throw new Error('unavailable')
  })
  const list = await loadHostTools(
    server,
    host,
    [pinned, url('page'), outside, broken, url('local'), `hm://${host}`],
    read,
  )
  expect(list.directoryError).toBe(false)
  expect(list.listed).toEqual([
    {
      url: pinned,
      title: 'Pinned name',
      summary: 'Pinned name description',
      origin: '',
      status: 'Pinned to an earlier version. A newer one is published.',
      error: '',
      latestError: false,
      tool: true,
    },
    {
      url: outside,
      title: 'Lookup',
      summary: 'Lookup description',
      origin: 'Tools app',
      status: 'Follows the latest version.',
      error: '',
      latestError: false,
      tool: true,
    },
    {
      url: broken,
      title: broken,
      summary: '',
      origin: '',
      status: '',
      error: 'Could not load',
      latestError: false,
      tool: true,
    },
  ])
  expect(list.unlisted).toEqual([
    {
      url: url('unlisted'),
      title: 'Child',
      summary: 'Child description',
      origin: '',
      status: 'Follows the latest version.',
      error: '',
      latestError: false,
      tool: true,
    },
  ])
  expect(fetch).toHaveBeenCalledTimes(1)
  const request = new URL(fetch.mock.calls[0]![0])
  expect(request.origin + request.pathname).toBe(`${server}/api/Query`)
  expect(JSON.parse(request.searchParams.get('includes')!)).toEqual([
    {space: uid, path: '/apps/host', mode: 'Children'},
  ])
  expect(read.mock.calls.filter(([, ref]) => ref === `${host}/local`).map(([, , version]) => version)).toEqual([
    v1,
    undefined,
  ])
  expect(read.mock.calls.filter(([, ref]) => ref === `${host}/broken`).map(([, , version]) => version)).toEqual([v1])
})

test('latest-only retry reads only latest, preserves exact pinned metadata and compares canonical version heads', async () => {
  const version = `${v1}.${v2}`
  const latestVersion = `${v2}.${CID.parse(v1).toString(base58btc)}`
  const link = url('pin', version)
  let available = false
  const read = mock<HostToolRead>(async (_server, ref, requested) => {
    if (requested === version) return tool(ref, 'Exact historical name', version)
    if (available) return tool(ref, 'Latest name', latestVersion)
    throw new Error('latest is unavailable')
  })
  const pinned = await loadHostTool(server, host, link, read)
  expect(pinned).toMatchObject({url: link, status: 'Could not check for a newer version', latestError: true, error: ''})
  available = true
  read.mockClear()
  expect(await loadHostTool(server, host, link, read, pinned)).toEqual({
    ...pinned,
    status: 'Pinned to this version.',
    latestError: false,
  })
  expect(read.mock.calls).toEqual([[server, `${host}/pin`]])
})

test('a broken pin never substitutes latest and recovers when retried', async () => {
  const link = url('pin', v1)
  let pinAvailable = false
  const read = mock<HostToolRead>(async (_server, ref, requested) => {
    if (requested === v1 && !pinAvailable) throw new Error('pin unavailable')
    return tool(ref, 'Recovered')
  })
  const failed = await loadHostTool(server, host, link, read)
  expect(failed).toMatchObject({url: link, error: 'Could not load', tool: true, latestError: false})
  expect(read.mock.calls).toEqual([[server, `${host}/pin`, v1]])
  pinAvailable = true
  expect(await loadHostTool(server, host, link, read, failed)).toMatchObject({
    url: link,
    title: 'Recovered',
    status: 'Pinned to this version.',
    error: '',
  })
})

test('missing version, changed type, and a redirected latest are unknown, not evidence of a newer pin', async () => {
  for (const latest of [
    {ref: `${host}/pin`, doc: {metadata: {type: toolType}}},
    {ref: `${host}/pin`, doc: {version: v2, metadata: {type: pageType}}},
    tool(`${host}/moved`, 'Other tool', v2),
  ]) {
    const read: HostToolRead = async (_server, ref, version) => (version ? tool(ref, 'Pinned') : latest)
    expect(await loadHostTool(server, host, url('pin', v1), read)).toMatchObject({latestError: true, error: ''})
  }
})

test('resolved non-tools are not errors, and unnamed external provenance falls back to an address', async () => {
  const link = `hm://${external}/elsewhere/tool`
  const read: HostToolRead = async (_server, ref) => {
    if (ref === `${external}/elsewhere/tool`) return tool(ref, 'External')
    if (ref === `${host}/page`) return {ref, doc: {metadata: {name: 'Page', type: pageType}}}
    throw new Error('unavailable')
  }
  expect(await loadHostTool(server, host, url('page'), read)).toMatchObject({tool: false, error: ''})
  expect(await loadHostTool(server, host, link, read)).toMatchObject({origin: link, tool: true, error: ''})
})

test('directory failure keeps listed tools and differs from a confirmed empty host', async () => {
  const read: HostToolRead = async (_server, ref) => tool(ref, 'Listed')
  directory(new Response('{}', {status: 503}))
  const broken = await loadHostTools(server, host, [url('listed')], read)
  expect(broken).toMatchObject({listed: [{title: 'Listed'}], unlisted: [], directoryError: true})
  directory(Response.json({results: []}))
  expect(await loadHostTools(server, host, [], read)).toEqual({listed: [], unlisted: [], directoryError: false})
})

test('host authoring is only offered for a live host and a matching owner or path-scoped delegate', async () => {
  const capability = {delegate: external, account: uid, role: 'WRITER', path: '/apps'}
  const fetch = directory(Response.json({capabilities: [capability]}))
  expect(await canWriteHost(server, host, uid, true)).toBe(false)
  expect(await canWriteHost(server, host, '', false)).toBe(false)
  expect(await canWriteHost(server, host, uid, false)).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
  expect(await canWriteHost(server, host, external, false)).toBe(true)
  const request = new URL(fetch.mock.calls[0]![0])
  expect(request.pathname).toBe('/api/ListCapabilities')
  expect(request.searchParams.get('targetId')).toBe(`hm://${host}`)
  for (const cap of [
    {...capability, noRecursive: true},
    {...capability, path: '/app'},
    {...capability, path: '/apps/other'},
    {...capability, role: 'READER'},
    {...capability, account: external},
  ]) {
    directory(Response.json({capabilities: [cap]}))
    expect(await canWriteHost(server, host, external, false)).toBe(false)
  }
  directory(new Response('Unavailable', {status: 503}))
  expect(await canWriteHost(server, host, external, false)).toBe(false)
})

test('exact host pins choose their own declarations and preserve the gateway', async () => {
  const historyRef = url('older-tool', v1)
  const liveRef = url('new-tool')
  const read: HostToolRead = async (origin, ref, version) => {
    expect(origin).toBe(version ? 'https://gateway.example' : server)
    expect(ref).toBe(host)
    return {ref, doc: {
      metadata: {type: 'hm://hyper.media/agent'},
      content: [card(version === v1 ? historyRef : liveRef)],
    }}
  }
  expect(await openToolHost(server, `https://gateway.example/hm/${host}?v=${v1}`, read)).toEqual({
    ref: host, server: 'https://gateway.example', historical: true, kind: 'agent', refs: [historyRef],
  })
  expect(await openToolHost(server, `hm://${host}`, read)).toEqual({
    ref: host, server, historical: false, kind: 'agent', refs: [liveRef],
  })
})

test('limits simultaneous card reads without changing signed order', async () => {
  directory(Response.json({results: []}))
  let active = 0
  let peak = 0
  const refs = Array.from({length: 24}, (_, i) => url(`tool-${i}`))
  const result = await loadHostTools(server, host, refs, async (_server, ref) => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return tool(ref, ref)
  })
  expect(result.listed.map((r) => r.url)).toEqual(refs)
  expect(peak).toBe(6)
})
