import {directoryPage} from './directory-pages'
import {decode} from '../../src/crypto/cbor'
import {PORT} from './ports'

// Fixed API responses for the local reader and bookmark Contracts.
// routes.ts reserves localhost for this site; it never proxies to a live server.
// A well-formed but unowned account id (every key byte 0x42): only this fixture serves it.
const site = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const root = `hm://${site}`
const bookmarkUid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const bookmarkRef = `hm://${bookmarkUid}/bookmark-fixture`
const oldVersion = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const discussionVersion = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
const versionsFixture = `${root}/history-fixture`
const replyVersion = 'bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq'
const appPath = '/bookmark-app'
const appRef = `hm://${bookmarkUid}${appPath}`
const appPage = {id: {uid: bookmarkUid, path: ['bookmark-app', 'forecast']}, metadata: {type: 'hm://hyper.media/page', name: 'Forecast dashboard'}}
const appTool = {id: {uid: bookmarkUid, path: ['bookmark-app', 'lookup']}, metadata: {type: 'hm://hyper.media/tool', name: 'Forecast tool'}}
const discussionPath = '/bookmark-discussion'
const discussionRef = `hm://${bookmarkUid}${discussionPath}`
const encodedDiscussionPath = '/bookmark-discussion/with#hash'
const encodedDiscussionRef = `hm://${bookmarkUid}/bookmark-discussion/with%23hash`
const rootId = `${bookmarkUid}/z6A3zqSiLpTfq6`
const replyId = `${bookmarkUid}/z6ABmJwg73c4Ty`
const comment = (id: string, version: string, text: string) => ({
  id,
  version,
  author: bookmarkUid,
  targetAccount: bookmarkUid,
  targetPath: discussionPath,
  createTime: '2025-01-01T00:00:00Z',
  content: [{block: {id: 'text', type: 'Paragraph', text}}],
})
const discussionRoot = comment(rootId, discussionVersion, 'Fixture thread root')
const discussionReply = {
  ...comment(replyId, replyVersion, 'Fixture saved reply'),
  replyParent: rootId,
  replyParentVersion: discussionVersion,
  threadRoot: rootId,
  threadRootVersion: discussionVersion,
}

// The encoded-path document owns a different thread, not a copy of the first document’s IDs.
const encodedRoot = {...discussionRoot, id: `${bookmarkUid}/z6A3zqSiLpTfq7`, targetPath: encodedDiscussionPath}

// A post to the thread root or a top-level comment must fail even if the UI looks correct.
export async function publishReadFixture(req: Request): Promise<Response> {
  try {
    const envelope = decode(new Uint8Array(await req.arrayBuffer())) as {blobs?: {data: Uint8Array}[]}
    if (envelope.blobs?.length !== 1) return Response.json({error: 'Expected one reply blob'}, {status: 400})
    const signed = decode(envelope.blobs[0]!.data) as Record<string, unknown>
    if (
      signed.path === discussionPath &&
      String(signed.version) === discussionVersion &&
      String(signed.replyParent) === replyVersion &&
      String(signed.threadRoot) === discussionVersion
    ) return api({})
  } catch {
    return Response.json({error: 'Invalid reply blob'}, {status: 400})
  }
  return Response.json({error: 'Reply was not addressed to the saved comment'}, {status: 422})
}

const pages = ['Glossary', ...Array.from({length: 20}, (_, i) => `Page ${i + 1}`)]
const glossaryButton = {
  block: {
    id: 'browse',
    type: 'Button',
    text: 'Open ordinary HTTP',
    link: `HTTP://127.0.0.1:${PORT}/activity/hm/api/config?x=%2f&x=a+b#part`,
  },
}
// The frame must mount even if this reserved domain never resolves.
const glossaryIdnButton = {
  block: {id: 'browse-idn', type: 'Button', text: 'Open international site', link: 'https://bücher.example/catalog'},
}
// Real inline annotations (not buttons) for the reader → web → Back journey.
const glossaryInlineLinks = [
  ['space', 'Open path with space', 'https://example.com/a b'],
  ['backslash', 'Open path with backslash', 'https://example.com/a)b\\c'],
  ['query-space', 'Open query with space', 'https://example.com/search?q=two words'],
  ['fragment-space', 'Open fragment with space', 'https://example.com/docs#two words'],
  ['path-query-space', 'Open path and query with spaces', 'https://example.com/a b?q=two words'],
].map(([id, text, link]) => ({
  block: {id: `raw-${id}`, type: 'Paragraph', text, annotations: [{type: 'Link', starts: [0], ends: [text!.length], link}]},
}))
const glossaryEscapedButton = {
  block: {id: 'browse-escaped', type: 'Button', text: 'Open escaped hostname', link: 'https://%65xample.com/docs'},
}
const rows = pages.map((name) => ({
  id: {uid: site, path: [name.toLowerCase().replace(' ', '-')]},
  metadata: {name},
  authors: [site],
}))
const bookmarkRow = {path: ['bookmark-fixture'], metadata: {name: 'Latest fixture'}}
const directoryRows = new Map([
  [site, rows.map(({id, ...row}) => ({...row, path: id.path}))],
  [bookmarkUid, [bookmarkRow]],
])

export async function queryReadFixture(req: Request): Promise<Response> {
  try {
    return Response.json(await directoryPage(req, directoryRows))
  } catch {
    return Response.json({error: 'Malformed fixture request'}, {status: 400})
  }
}

const api = (json: unknown) => Response.json({json})

export function isBookmarkDocumentFixture(url: URL): boolean {
  if (url.pathname === '/api/Query') {
    const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
    return include?.space === bookmarkUid && include.path === appPath && include.mode === 'Children'
  }
  const idParam = url.searchParams.get('id')
  if (url.pathname === '/api/ListComments')
    return JSON.parse(url.searchParams.get('targetId') ?? '{}')?.id === discussionRef
  if (['/api/Resource', '/api/DocumentInfo', '/api/ResourceMetadata'].includes(url.pathname) && idParam === discussionRef) return true
  if (url.pathname === '/api/Resource' && idParam === `hm://${rootId}`) return true
  if (url.pathname !== '/api/Resource' && url.pathname !== '/api/DocumentInfo') return false
  const id = url.searchParams.get('id')
  return id === appRef || id === bookmarkRef || id === `${bookmarkRef}?v=${oldVersion}`
}

export function readFixture(url: URL): Response {
  const id = url.searchParams.get('id')
  switch (url.pathname) {
    case '/hm/api/config':
      return Response.json({registeredAccountUid: site})
    case '/api/Account':
      if (id === site) return api({type: 'account', metadata: {name: 'Hypermedia'}})
      break
    case '/api/DocumentInfo':
      if (id === discussionRef)
        return api({type: 'document', id: {uid: bookmarkUid, path: [discussionPath.slice(1)]}, version: discussionVersion})
      if (id === bookmarkRef)
        return api({
          type: 'document',
          id: {uid: bookmarkUid, path: ['bookmark-fixture']},
          version: 'latest-fixture',
          activitySummary: {commentCount: 1, latestChangeTime: {seconds: '1738368000'}},
        })
      break
    case '/api/ListChanges':
      if (url.searchParams.get('targetId') === versionsFixture)
        return api({changes: [
          {id: 'fixture-last', author: site, createTime: '2025-01-01T12:00:00Z'},
          ...Array.from({length: 18}, (_, i) => ({id: `fixture-${i}`, author: site, createTime: '2025-06-01T12:00:00Z', deps: [i === 17 ? 'fixture-last' : `fixture-${i + 1}`]})),
          {id: oldVersion, author: site, createTime: '2026-01-01T12:00:00Z', deps: ['fixture-0']},
          {id: discussionVersion, author: site, createTime: '2026-02-01T12:00:00Z', deps: [oldVersion]},
        ], latestVersion: discussionVersion})
      break
    case '/api/ListEvents': {
      const scope = url.searchParams.get('filterResource')
      const types: string[] = JSON.parse(url.searchParams.get('filterEventType') ?? '[]')
      const cursor = url.searchParams.get('pageToken')
      const actor = {metadata: {name: 'Fixture writer'}}
      const docId = (uid: string, path: string[]) => ({uid, path, version: oldVersion})
      const rootUpdate = {id: 'root', type: 'doc-update', time: '2026-12-06T12:00:00Z', author: actor, docId: docId(site, []), document: {metadata: {name: 'Hypermedia'}}}
      const childUpdate = {id: 'child', type: 'doc-update', time: '2026-12-05T12:00:00Z', author: actor, docId: docId(site, ['glossary']), document: {metadata: {name: 'Glossary'}}}
      const thread = {id: 'thread', type: 'comment', time: '2026-12-04T12:00:00Z', author: actor, commentId: replyId, comment: discussionReply, target: {metadata: {name: 'Bookmark discussion fixture'}}}
      const citation = {id: 'cite', type: 'citation', citationType: 'd', time: '2026-12-03T12:00:00Z', author: actor, source: {id: {...docId(bookmarkUid, ['bookmark-fixture']), blockRef: 'wanted'}}, target: {metadata: {name: 'Bookmark discussion fixture'}}}
      if (scope === versionsFixture && types.includes('Ref')) {
        const snapshot = (version: string, time: string) => ({
          id: `ref-${version}`, type: 'doc-update', time,
          author: {id: {uid: site}, metadata: {name: 'Fixture writer'}},
          docId: {id: versionsFixture, uid: site, path: ['history-fixture'], version},
          document: {version},
        })
        const latest = snapshot(discussionVersion, '2026-02-01T12:00:00Z')
        return api(cursor === 'older'
          ? {events: [latest, snapshot('fixture-last', '2025-01-01T12:00:00Z')], nextPageToken: ''}
          : {events: [latest, snapshot(oldVersion, '2026-01-01T12:00:00Z'), ...Array.from({length: 18}, (_, i) => snapshot(`fixture-${i}`, '2025-06-01T12:00:00Z'))], nextPageToken: 'older'})
      }
      if (scope === `${root}*` && types.includes('Ref'))
        return api(cursor ? {events: [rootUpdate, childUpdate], nextPageToken: ''} : {events: [rootUpdate], nextPageToken: 'older'})
      if (scope === root && types.includes('Ref')) return api({events: [rootUpdate], nextPageToken: ''})
      if (scope === discussionRef) return api({events: [...(types.includes('Comment') ? [thread] : []), ...(types.includes('doc/Link') ? [citation] : [])], nextPageToken: ''})
      return api({events: [], nextPageToken: ''})
    }
    case '/api/ResourceMetadata':
      if (id === root) return api({metadata: {name: 'Hypermedia'}})
      if (id === discussionRef || id === encodedDiscussionRef) return api({metadata: {name: 'Bookmark discussion fixture'}})
      break
    case '/api/Resource': {
      if ([versionsFixture, `${versionsFixture}?v=${oldVersion}`, `${versionsFixture}?v=${discussionVersion}`].includes(id)) {
        const archived = id.endsWith(oldVersion)
        return api({type: 'document', document: {
          account: site, path: '/history-fixture', version: archived ? oldVersion : discussionVersion,
          metadata: {name: archived ? 'Archived history fixture' : 'Latest history fixture'},
          authors: [site], content: [],
        }})
      }
      // Both bookmark spellings read one resource. A publication exposes its exact Share address on screen.
      if (id === `${root}/caf%C3%A9`)
        return api({type: 'document', document: {
          account: site, path: '/café', version: oldVersion, authors: [],
          metadata: {name: 'Unicode bookmark fixture', type: 'hm://hyper.media/agent'},
          content: [{block: {id: 'fixture', type: 'Paragraph', text: 'Same Unicode passage'}}],
        }})
      // A document moved to moved-target (page-details' moved-range case); the target has a real version CID, so a
      // pinned link to it reopens.
      if (id === `hm://${bookmarkUid}/moved-fixture`)
        return api({type: 'redirect', redirectTarget: {id: `hm://${bookmarkUid}/moved-target`}})
      if (id === `hm://${bookmarkUid}/moved-target` || id === `hm://${bookmarkUid}/moved-target?v=${replyVersion}`)
        return api({type: 'document', document: {
          account: bookmarkUid, path: '/moved-target', version: replyVersion, updateTime: '2025-01-01T00:00:00Z',
          metadata: {name: 'Moved fixture'}, authors: [],
          content: [
            {block: {id: 'other', type: 'Paragraph', text: 'Not the saved block.'}},
            {block: {id: 'wanted', type: 'Code', text: 'moved block text'}},
          ],
        }})
      if (id === appRef)
        return api({type: 'document', document: {
          account: bookmarkUid, path: appPath, version: oldVersion,
          updateTime: '2025-01-01T00:00:00Z',
          metadata: {type: 'hm://hyper.media/app', name: 'Weather app fixture'},
          content: [
            {block: {id: 'intro', type: 'Code', text: 'Parent app prose'}},
            {block: {id: 'tool-card', type: 'Embed', link: `${appRef}/lookup`}},
            {block: {id: 'page-card', type: 'Embed', link: `${appRef}/forecast`}},
          ],
        }})
      if (id === `hm://${encodedRoot.id}`) return api({type: 'comment', comment: encodedRoot})
      if (id === `hm://${rootId}` || id === `hm://${replyId}`)
        return api({type: 'comment', comment: id === `hm://${rootId}` ? discussionRoot : discussionReply})
      if (id === discussionRef || id === encodedDiscussionRef)
        return api({type: 'document', document: {
          account: bookmarkUid,
          path: id === encodedDiscussionRef ? encodedDiscussionPath : discussionPath,
          version: discussionVersion,
          metadata: {name: 'Bookmark discussion fixture'},
          authors: [],
          content: [],
        }})
      if (id === bookmarkRef || id === `${bookmarkRef}?v=${oldVersion}`) {
        const fixed = id !== bookmarkRef
        return api({
          type: 'document',
          document: {
            account: bookmarkUid,
            path: '/bookmark-fixture',
            version: fixed ? oldVersion : 'latest-fixture',
            updateTime: '2025-01-01T00:00:00Z',
            metadata: {name: fixed ? 'Archived fixture' : 'Latest fixture'},
            authors: [],
            content: [
              {block: {id: 'other', type: 'Paragraph', text: 'Not the saved block.'}},
              {block: {id: 'wanted', type: 'Code', text: fixed ? 'archived block text' : 'latest block text'}},
            ],
          },
        })
      }
      // Ask's gateway case: a page named "prices%25" (hm path prices%2525), pinned, with a block whose text has a range.
      if (id === `${root}/prices%2525` || id === `${root}/prices%2525?v=${oldVersion}`)
        return api({type: 'document', document: {
          account: site, path: '/prices%25', version: oldVersion,
          updateTime: '2025-01-01T00:00:00Z',
          metadata: {name: 'Prices'},
          authors: [site],
          content: [{block: {id: 'section', type: 'Paragraph', text: 'Prices rise and fall with the season.'}}],
        }})
      const name = id === root ? 'Hypermedia' : rows.find((r) => `${root}/${r.id.path[0]}` === id)?.metadata.name
      if (!name) return api({type: 'not-found'})
      return api({
        type: 'document',
        document: {
          metadata: {name},
          updateTime: '2025-01-01T00:00:00Z',
          authors: [site],
          content: [
            {block: {id: 'intro', type: 'Paragraph', text: `Welcome to ${name}.`}},
            ...(id === `${root}/glossary` ? [glossaryButton, glossaryIdnButton, glossaryEscapedButton, ...glossaryInlineLinks] : []),
            ...(id === root ? [
              {block: {id: 'reading', type: 'Paragraph', text: 'Read the site.'}},
              {block: {id: 'directory', type: 'Paragraph', text: 'Browse the directory.'}},
            ] : []),
          ],
        },
      })
    }
    case '/api/Query': {
      const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
      if (include?.space === bookmarkUid && include.path === '' && include.mode === 'AllDescendants')
        return api({results: [bookmarkRow]})
      if (include?.space === bookmarkUid && include.path === appPath && include.mode === 'Children')
        return api({results: [appTool, appPage]})
      if (include?.space === bookmarkUid && [discussionPath, encodedDiscussionPath, '/bookmark-fixture'].includes(include.path) && include.mode === 'Children')
        return api({results: []})
      if (include?.space === site && ['Children', 'AllDescendants'].includes(include.mode))
        return api({results: include.path === '' ? rows : []})
      break
    }
    // Search and go on this fixture server finds only the bookmark fixture, so a hit is known in advance.
    case '/api/Search':
      if ((url.searchParams.get('query') ?? '').toLowerCase().includes('fixture'))
        return api({entities: [{type: 'document', id: {id: bookmarkRef}, title: 'Latest fixture', parentNames: ['Latest fixture']}]})
      return api({entities: []})
    case '/api/ListComments': {
      const target = JSON.parse(url.searchParams.get('targetId') ?? '{}').id
      const comments = target === discussionRef ? [discussionRoot, discussionReply] : target === encodedDiscussionRef ? [encodedRoot] : []
      return api({comments, authors: {[bookmarkUid]: {metadata: {name: 'Fixture writer'}}}})
    }
  }
  return new Response('No such read fixture', {status: 404})
}
