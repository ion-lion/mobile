import {decode} from '../../src/crypto/cbor'

// Fixed API responses for the four home-navigation cases in read.test.contract.
// routes.ts reserves localhost for this site; it never proxies to a live server.
// A well-formed but unowned account id (every key byte 0x42): only this fixture serves it.
const site = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const root = `hm://${site}`
const bookmarkUid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const bookmarkRef = `hm://${bookmarkUid}/bookmark-fixture`
const oldVersion = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const discussionVersion = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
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

// The profile test's account (the public test mnemonic in profile.test.contract). Its home starts unpublished; a
// published profile change sets the name and summary that Account then returns, so publish and reread need no live
// server. Every publish is answered from this one record, kept for the life of the test server.
export const profileAccount = 'z6MkhMSRCyK9KkAzTmzTKSfuNMaEuYZUJacWmbqiHYkCQgSW'
let profile: {name: string; summary: string; version: number} | null = null

/** Whether `url` reads the profile test account's home or profile, which only this fixture serves. */
export function isProfileFixture(url: URL): boolean {
  const id = url.searchParams.get('id')
  return (url.pathname === '/api/Account' && id === profileAccount) || (url.pathname === '/api/Resource' && id === `hm://${profileAccount}`)
}

/** The name and summary a signed profile change sets, if `blob` is one. */
function profileChange(blob: Record<string, any>): {name?: string; summary?: string} | null {
  if (blob.type !== 'Change' || !Array.isArray(blob.body?.ops)) return null
  const out: {name?: string; summary?: string} = {}
  for (const op of blob.body.ops)
    for (const attr of op?.type === 'SetAttributes' ? op.attrs ?? [] : [])
      if (attr?.key?.length === 1 && ['name', 'summary'].includes(attr.key[0]) && typeof attr.value === 'string')
        out[attr.key[0] as 'name' | 'summary'] = attr.value
  return out.name === undefined ? null : out
}

/** Accepts a signed profile change for `profileAccount`; null when the envelope holds none (another fixture's). */
export async function publishProfileFixture(req: Request): Promise<Response | null> {
  try {
    const envelope = decode(new Uint8Array(await req.arrayBuffer())) as {blobs?: {data: Uint8Array}[]}
    for (const b of envelope.blobs ?? []) {
      const change = profileChange(decode(b.data) as Record<string, any>)
      if (change) {
        profile = {name: change.name!, summary: change.summary ?? '', version: (profile?.version ?? 0) + 1}
        return api({})
      }
    }
  } catch {}
  return null
}

// This fixture accepts a profile change for `profileAccount` and otherwise only a reply to the saved nested
// comment. A post to the thread root or a top-level comment must fail even if the UI looks correct.
export async function publishReadFixture(req: Request): Promise<Response> {
  const published = await publishProfileFixture(req.clone())
  if (published) return published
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
const rows = pages.map((name) => ({
  id: {uid: site, path: [name.toLowerCase().replace(' ', '-')]},
  metadata: {name},
  authors: [site],
}))
const api = (json: unknown) => Response.json({json})

export function isBookmarkDocumentFixture(url: URL): boolean {
  if (url.pathname === '/api/Query') {
    const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
    return include?.space === bookmarkUid && include.path === appPath && include.mode === 'Children'
  }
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
      if (id === profileAccount)
        return api(profile
          ? {type: 'account', id: {uid: profileAccount, version: `profile-${profile.version}`}, metadata: {name: profile.name, summary: profile.summary}}
          : {type: 'account-not-found'})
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
    case '/api/ResourceMetadata':
      if (id === discussionRef) return api({metadata: {name: 'Bookmark discussion fixture'}})
      break
    case '/api/Resource': {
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
      const name = id === root ? 'Hypermedia' : rows.find((r) => `${root}/${r.id.path[0]}` === id)?.metadata.name
      if (!name) return api({type: 'not-found'})
      return api({
        type: 'document',
        document: {
          metadata: {name},
          authors: [site],
          content: [{block: {id: 'intro', type: 'Paragraph', text: `Welcome to ${name}.`}}],
        },
      })
    }
    case '/api/Query': {
      const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
      if (include?.space === bookmarkUid && include.path === '' && include.mode === 'AllDescendants')
        return api({results: [{path: ['bookmark-fixture'], metadata: {name: 'Latest fixture'}}]})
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
    case '/api/ListComments':
      if ([discussionRef, encodedDiscussionRef].includes(JSON.parse(url.searchParams.get('targetId') ?? '{}').id))
        return api({comments: [discussionRoot, discussionReply], authors: {[bookmarkUid]: {metadata: {name: 'Fixture writer'}}}})
      return api({comments: [], authors: {}})
  }
  return new Response('No such read fixture', {status: 404})
}
