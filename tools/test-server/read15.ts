// Test-only, closed-world Seed read API. Never forwards to a hosted service.
import {createSpaceSettingsFixture} from './space-settings-fixture.mjs'
import data from './read15-fixtures.json'
import {directoryPage} from './directory-pages'
import {largeDirectoryRows} from './large-directory'
import {READ15_PORTS} from './ports'
import {bookmarkExamples} from '../../src/read/bookmarks'

type Spec = {metadata: {name: string; type?: string}; text: string; embed?: string; isCollection?: boolean}
// An addressable fixture kept out of the directory inventory used by the READ15 suite.
const exportPath = 'export-sample'
const exportRevision = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const exportMetadata = {name: 'Field notes', summary: 'A synthetic document for the export walkthrough.'}
const exportImage = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAW0lEQVR4nO3PQQ2AMBAAwTrBHq/qqg/coAIRPCaXbLICdta1z+gWPwigDwLogwD6IIA+CKAPAuiDAPoggD4IoA/+At7nHl0AXQBdAF0AXQBdAF0AXQBdAN14wAe8kXLxZiISPQAAAABJRU5ErkJggg==',
  'base64',
)
const exportFile = 'Fixture attachment.\n'
const exportImagePath = '/export-media/field-photo.png'
const exportFilePath = '/export-media/field-checklist.txt'

function exportDocument(origin: string) {
  return {
    account: data.uid, path: `/${exportPath}`, version: exportRevision, metadata: exportMetadata, authors: [],
    content: [
      {block: {id: 'exporttext', type: 'Paragraph', text: 'Field notes body.'}},
      {block: {id: 'exportimage', type: 'Image', text: 'Field photo', link: origin + exportImagePath, attributes: {name: 'Field photo.png'}}},
      {block: {id: 'exportfile', type: 'File', link: origin + exportFilePath, attributes: {name: 'Field checklist.txt'}}},
    ],
  }
}
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Cache-Control': 'no-store',
}
const routes = new Set([
  '/hm/api/config',
  '/api/Account',
  '/api/Resource',
  '/api/Search',
  '/api/ResourceMetadata',
  '/api/Query',
  '/api/QueryDocuments',
  '/api/ListComments',
  exportImagePath,
  exportFilePath,
  // The redesigned reader reads each page's citation and comment counts (margin notes, Page details).
  '/api/InteractionSummary',
  '/api/ListChanges',
])
export const fixtureUid = data.uid
// The sites of the app's built-in example bookmarks. Start asks the current server for each bookmarked site's home
// name and icon (bookmark-reader.ts, siteMark), and a fresh install's shelf holds the examples, so this closed world
// answers those two reads for their home documents, as hyper.media would, instead of rejecting them.
const exampleSites = new Map(
  bookmarkExamples.map((b) => [new URL(b.url).host, {name: 'Seed Hypermedia'}] as const),
)

type CommentSpec = {tsid: string; path: string; text: string; createTime: string; version?: string; threadRoot?: string; threadRootVersion?: string; replyParent?: string}
// Every fixture comment is public and signed by the fixture account; ids are `<uid>/<tsid>` as Seed's are.
const commentOf = (c: CommentSpec) => ({
  id: `${data.uid}/${c.tsid}`,
  version: c.version ?? `bafyread15${c.tsid.toLowerCase()}`,
  author: data.uid,
  targetAccount: data.uid,
  targetPath: `/${c.path}`,
  ...(c.threadRoot
    ? {
        threadRoot: `${data.uid}/${c.threadRoot}`,
        threadRootVersion: c.threadRootVersion ?? `bafyread15${c.threadRoot.toLowerCase()}`,
        replyParent: `${data.uid}/${c.replyParent}`,
        replyParentVersion: c.replyParent === c.threadRoot && c.threadRootVersion
          ? c.threadRootVersion : `bafyread15${c.replyParent!.toLowerCase()}`,
      }
    : {}),
  content: [{block: {id: `b${c.tsid}`, type: 'Paragraph', text: c.text, attributes: {}, annotations: []}, children: []}],
  createTime: c.createTime,
  visibility: 'PUBLIC',
})
const comments = data.comments.items.map(commentOf)
const directComments = data.directComments.items.map(commentOf)
const commentsOn = (path: string) => comments.filter((c) => c.targetPath === `/${path}`)

export function createRead15Fixture(label = 'primary', large = false) {
  const specs: Record<string, Spec> = large ? {
    '': {metadata: {name: 'Large space'}, text: 'Synthetic directory fixture with 2,550 documents.'},
    ...Object.fromEntries(largeDirectoryRows.map(({path, metadata}) => [
      path.join('/'), {metadata, text: `${metadata.name} in the large directory fixture.`},
    ])),
  } : data.documents
  let failDirectory = false
  const counts = {
    injectedFailures: 0,
    label,
    total: 0,
    get: 0,
    writes: 0,
    unknown: 0,
    rejected: 0,
    sideEffects: 0,
    byMethod: {} as Record<string, number>,
    byPath: {} as Record<string, number>,
    byRequest: {} as Record<string, number>,
    byStatus: {} as Record<string, number>,
  }
  const bump = (map: Record<string, number>, key: string) => {
    map[key] = (map[key] ?? 0) + 1
  }
  const snapshot = () => structuredClone(counts)
  const json = (body: unknown, status = 200) => Response.json(body, {status, headers: CORS})
  const envelope = (value: unknown) => json({json: value})
  const pathOf = (id: string | null): string | undefined => {
    if (!id) return undefined
    try {
      const u = new URL(id)
      if (u.protocol !== 'hm:' || u.host !== data.uid) return undefined
      const path = decodeURIComponent(u.pathname).replace(/^\/+|\/+$/g, '')
      return path === exportPath || Object.hasOwn(specs, path) ? path : undefined
    } catch {
      return undefined
    }
  }
  const document = (path: string) => {
    const spec = specs[path]!
    const content: any[] = [
      {
        block: {
          id: 'read15body',
          type: 'Paragraph',
          text: label === 'secondary' ? `Second site: ${spec.text}` : spec.text,
          attributes: {},
          annotations: [],
        },
        children: [],
      },
    ]
    if (spec.embed)
      content.push({
        block: {
          id: 'read15agentlink',
          type: 'Embed',
          link: `hm://${data.uid}/${spec.embed}`,
          attributes: {view: 'Card'},
        },
        children: [],
      })
    return {account: data.uid, path: path ? `/${path}` : '', metadata: spec.metadata, content, authors: []}
  }
  const rows = Object.entries(specs)
    .filter(([path]) => path)
    .map(([path, spec]) => ({
      id: {uid: data.uid, path: path.split('/')},
      path: path.split('/'),
      metadata: spec.metadata,
      authors: [],
      isCollection: spec.isCollection ?? false,
    }))
  function route(url: URL): Response {
    const q = url.searchParams
    switch (url.pathname) {
      case exportImagePath:
        return new Response(exportImage, {headers: {...CORS, 'Content-Type': 'image/png'}})
      case exportFilePath:
        return new Response(exportFile, {headers: {...CORS, 'Content-Type': 'text/plain'}})
      case '/hm/api/config':
        return json({registeredAccountUid: data.uid})
      case '/api/Search': {
        const query = q.get('query')
        const path = query === 'origin fixture quick' || query === 'origin fixture explore' ? 'ion' : ''
        return json({entities: path ? [{
          type: 'document', id: {id: `hm://${data.uid}/${path}`},
          title: label === 'secondary' ? 'Second site search match' : 'First site search match',
        }] : []})
      }
      case '/api/Account': {
        const example = exampleSites.get(q.get('id') ?? '')
        if (example) return envelope({type: 'account', id: {uid: q.get('id')}, metadata: example})
        return q.get('id') === data.uid
          ? envelope({type: 'account', id: {uid: data.uid}, metadata: specs['']!.metadata})
          : json({error: 'Unknown fixture account'}, 404)
      }
      case '/api/Resource':
      case '/api/ResourceMetadata': {
        const id = q.get('id')
        const home = url.pathname === '/api/ResourceMetadata' ? q.get('id')?.replace(/^hm:\/\//, '') : undefined
        const example = home && exampleSites.get(home)
        if (example) return envelope({metadata: example})
        if (url.pathname === '/api/Resource') {
          const [ref, search] = (id ?? '').split('?', 2)
          const version = new URLSearchParams(search).get('v')
          // The configured (primary) site does not have these comments; the supplied gateway does.
          const direct = label === 'secondary'
            ? directComments.find((c) => ref === `hm://${c.id}` && (version === null || c.version === version))
            : undefined
          const comment = direct ?? comments.find((c) => `hm://${c.id}` === id)
          if (comment) return envelope({type: 'comment', id: comment.id, comment})
        }
        if (id === `hm://${data.uid}/${exportPath}` || id === `hm://${data.uid}/${exportPath}?v=${exportRevision}`) {
          return envelope(url.pathname === '/api/Resource'
            ? {type: 'document', document: exportDocument(url.origin)}
            : {metadata: exportMetadata})
        }
        const path = pathOf(id)
        if (path === undefined || path === exportPath) return json({error: 'Unknown fixture document or revision'}, 404)
        return envelope(
          url.pathname === '/api/Resource'
            ? {type: 'document', document: document(path)}
            : {metadata: specs[path]!.metadata},
        )
      }
      case '/api/ListComments': {
        const raw = q.get('targetId') ?? ''
        // Mobile's targetIdJson is JSON {uid,path}; also accept a canonical hm:// ref for direct probes.
        let path = pathOf(raw)
        if (raw.startsWith('{')) {
          const target = JSON.parse(raw)
          if (
            target.uid === data.uid &&
            (target.path === null ||
              (Array.isArray(target.path) && target.path.every((p: unknown) => typeof p === 'string')))
          )
            path = pathOf(`hm://${target.uid}/${(target.path ?? []).join('/')}`)
        }
        return path === undefined
          ? json({error: 'Unknown fixture comment target'}, 404)
          : envelope({comments: commentsOn(path), authors: {[data.uid]: {metadata: specs['']!.metadata}}})
      }
      case '/api/InteractionSummary': {
        // A read like the others: these publications have no citations or comments.
        let id: string | null = null
        try {
          id = JSON.parse(q.get('id') ?? 'null')?.id ?? null
        } catch {}
        return pathOf(id) === undefined
          ? json({error: 'Unknown fixture document'}, 404)
          : envelope({citations: 0, comments: 0, changes: 0, children: 0, authorUids: [], blocks: {}})
      }
      case '/api/ListChanges': {
        // Page details' version history: these publications expose no change history.
        const id = q.get("targetId")
        return pathOf(id) === undefined
          ? json({error: 'Unknown fixture document'}, 404)
          : envelope({changes: [], latestVersion: ''})
      }
      case '/api/Query': {
        const includes = JSON.parse(q.get('includes') ?? 'null')
        if (!Array.isArray(includes) || includes.length !== 1) return json({error: 'Expected one fixture include'}, 400)
        const include = includes[0]
        if (!include || include.space !== data.uid) return json({error: 'Unknown fixture space'}, 404)
        if (typeof include.path !== 'string' || !['Children', 'AllDescendants'].includes(include.mode))
          return json({error: 'Unsupported fixture query'}, 400)
        const parent = include.path.replace(/^\/+|\/+$/g, '')
        if (failDirectory && include.mode === 'AllDescendants') {
          failDirectory = false
          counts.injectedFailures++
          return json({error: 'Injected directory outage'}, 503)
        }
        const prefix = parent ? parent + '/' : ''
        if (!Object.hasOwn(specs, parent) && !rows.some((row) => row.path.join('/').startsWith(prefix)))
          return json({error: 'Unknown fixture query path'}, 404)
        return envelope({
          results: rows.filter((row) => {
            const path = row.path.join('/')
            return (
              path.startsWith(prefix) &&
              path !== parent &&
              (include.mode === 'AllDescendants' || !path.slice(prefix.length).includes('/'))
            )
          }),
        })
      }
      default:
        return json({error: 'Unknown fixture route'}, 404)
    }
  }
  const directoryRows = new Map([[data.uid, rows]])
  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url)
    // Observing counts must not change the evidence. No HTTP reset; restart or compare snapshots.
    if (req.method === 'GET' && url.pathname === '/_counts') return json(snapshot())
    counts.total++
    bump(counts.byMethod, req.method)
    bump(counts.byPath, url.pathname)
    bump(counts.byRequest, `${req.method} ${url.pathname}${url.search}`)
    if (req.method === 'GET') counts.get++
    const pagedRead = req.method === 'POST' && url.pathname === '/api/QueryDocuments'
    const write = !pagedRead && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    if (write) counts.writes++
    const unknown = !routes.has(url.pathname)
    if (unknown) counts.unknown++
    // Conservative attempted-side-effect count: all writes, and GET/HEAD to any non-read route.
    if (write || (unknown && ['GET', 'HEAD'].includes(req.method))) counts.sideEffects++
    let response: Response
    if (req.method === 'OPTIONS') response = new Response(null, {status: 204, headers: CORS})
    else if (pagedRead) {
      if (failDirectory) {
        failDirectory = false
        counts.injectedFailures++
        response = json({error: 'Injected directory outage'}, 503)
      } else {
        try {
          response = json(await directoryPage(req, directoryRows))
        } catch {
          response = json({error: 'Malformed fixture request'}, 400)
        }
      }
    }
    else if (req.method !== 'GET') response = json({error: 'Read-only fixture'}, 405)
    else {
      try {
        response = route(url)
      } catch {
        response = json({error: 'Malformed fixture request'}, 400)
      }
    }
    bump(counts.byStatus, String(response.status))
    if (response.status >= 400) counts.rejected++
    return response
  }
  return {
    handle,
    snapshot,
    clearDirectoryFailure: () => {
      failDirectory = false
    },
    failNextDirectory: () => {
      failDirectory = true
    },
  }
}

export const read15 = createRead15Fixture()
export const read15Secondary = createRead15Fixture('secondary')

// The secondary listener has two independent virtual hosts. Preserve the READ15 site on
// 127.0.0.1; localhost serves only the disposable space owner fixture, with no upstream.
let spaceFixture: Awaited<ReturnType<typeof createSpaceSettingsFixture>> | undefined
async function secondaryHost(req: Request) {
  const url = new URL(req.url)
  if (url.hostname !== 'localhost') return read15Secondary.handle(req)
  if (req.method === 'POST' && url.pathname === '/space-settings-fixture/reset') {
    spaceFixture = await createSpaceSettingsFixture()
    return Response.json({ok: true})
  }
  if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: CORS})
  const response = await spaceFixture?.handle(req) ?? new Response('Reset fixture first', {status: 503})
  for (const [key, value] of Object.entries(CORS)) response.headers.set(key, value)
  return response
}

/** Same process as Exact's combined test server: exit tears down both listeners. Fail loudly on occupied ports. */
export function startRead15Fixtures() {
  const servers: ReturnType<typeof Bun.serve>[] = []
  try {
    for (const [port, fixture] of [
      [READ15_PORTS[0], read15],
      [READ15_PORTS[1], {handle: secondaryHost}],
    ] as const)
      servers.push(Bun.serve({hostname: '127.0.0.1', port, fetch: fixture.handle}))
  } catch (error) {
    for (const server of servers) server.stop(true)
    throw error
  }
  console.log(`READ15 read-only fixtures: http://127.0.0.1:${READ15_PORTS[0]} + http://127.0.0.1:${READ15_PORTS[1]}; GET /_counts`)
  return servers
}
