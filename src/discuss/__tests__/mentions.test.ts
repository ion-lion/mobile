import {afterEach, expect, spyOn, test} from 'bun:test'
import {resolveMention, searchMentions} from '../mentions'

const server = 'https://gateway.test'
const site = 'https://site.test'
const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const person = 'z6MkgisVMELvqnsCo3dYmtVpy8PiqPGMVwfAyBWFn84vebq4'
const oldHead = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
const newHead = 'bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq'
const json = (value: unknown) => Response.json({json: value})
const account = (title: string, extra = {}) => ({type: 'account', id: {uid: person, path: []}, title, ...extra})
const document = (title: string, path = ['notes', 'roadmap'], version = newHead) => ({
  type: 'document',
  id: {uid, path, version, latest: true},
  title,
})

let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

function mockFetch(handler: (url: URL) => Response) {
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => handler(new URL(String(input))))
  return fetchSpy
}

test('search uses Seed candidate modes and the acting account for contact names; people come first', async () => {
  const requests: URL[] = []
  mockFetch((url) => {
    requests.push(url)
    return url.searchParams.get('mode') === 'account'
      ? json([
          account('Captain', {petname: 'Captain', publicName: 'Eric Captain', icon: 'ipfs://avatar'}),
          account('Unrelated'),
        ])
      : json([document('Captain')])
  })
  const rows = await searchMentions(`${server}/`, uid, '  CAPTAIN  ', {})
  expect(requests.map((r) => r.searchParams.get('mode')).sort()).toEqual(['account', 'document'])
  for (const r of requests) {
    expect(r.origin + r.pathname).toBe(`${server}/api/MentionCandidates`)
    expect(r.searchParams.get('query')).toBe('CAPTAIN')
    expect(r.searchParams.get('perspectiveAccountUid')).toBe(uid)
  }
  expect(rows).toEqual([
    {
      kind: 'account',
      label: 'Captain',
      origin: 'Eric Captain',
      icon: `${server}/hm/api/image/avatar?size=S`,
      href: `hm://${person}/:profile`,
    },
    {
      kind: 'document',
      label: 'Captain',
      origin: 'z6Mkfz…AsmB / notes',
      icon: '',
      href: `hm://${uid}/notes/roadmap?v=${newHead}&l`,
    },
  ])
})

test('search deduplicates documents, skips unversioned candidates and limits rows', async () => {
  mockFetch((url) => {
    expect(url.searchParams.has('perspectiveAccountUid')).toBe(false)
    return url.searchParams.get('mode') === 'account'
      ? json([])
      : json([
          document('Guide', ['missing'], ''),
          document('Guide', ['guide']),
          document('Guide', ['guide'], oldHead),
          ...Array.from({length: 25}, (_, i) => document(`Guide ${i}`, [`guide-${i}`])),
        ])
  })
  const rows = await searchMentions(server, '', 'guide', {})
  expect(rows).toHaveLength(12)
  expect(rows.filter((r) => r.href.startsWith(`hm://${uid}/guide?`))).toHaveLength(1)
  expect(rows.some((r) => r.href.includes('/missing'))).toBe(false)
})

test('empty search results are distinct from either request failing', async () => {
  mockFetch(() => json([]))
  expect(await searchMentions(server, '', '', {})).toEqual([])
  fetchSpy.mockRestore()
  mockFetch((url) => (url.searchParams.get('mode') === 'account' ? json([]) : new Response('', {status: 503})))
  await expect(searchMentions(server, '', 'guide', {})).rejects.toThrow('503')
  fetchSpy.mockRestore()
  mockFetch(() => json({error: 'not a candidate list'}))
  await expect(searchMentions(server, '', 'guide', {})).rejects.toThrow('unreadable')
})

test('pasted gateway document reads the cited head on its own origin and preserves the exact fragment', async () => {
  const pinned = `hm://${uid}/notes/roadmap?v=${oldHead}`
  mockFetch((url) => {
    expect(url.origin + url.pathname).toBe(`${site}/api/Resource`)
    expect(url.searchParams.get('id')).toBe(pinned)
    return json({
      type: 'document',
      document: {
        account: uid,
        path: '/notes/roadmap',
        version: oldHead,
        metadata: {name: 'Earlier roadmap', icon: 'ipfs://doc'},
      },
    })
  })
  expect(
    await resolveMention(server, `https://site.test/hm/${uid}/notes/roadmap?v=${oldHead}#block01%5B2%3A8%5D`),
  ).toEqual({
    kind: 'document',
    label: 'Earlier roadmap',
    origin: 'z6Mkfz…AsmB / notes',
    icon: `${site}/hm/api/image/doc?size=S`,
    href: `${pinned}#block01%5B2%3A8%5D`,
  })
})

test('an account URL resolves via Account; a bare Seed UID is a home document, not a profile', async () => {
  mockFetch((url) => {
    expect(url.origin).toBe(server)
    const id = url.searchParams.get('id')
    if (url.pathname === '/api/Account') {
      expect(id).toBe(uid)
      return json({type: 'account', id: {uid: person}, metadata: {name: 'Eric'}})
    }
    expect(url.pathname).toBe('/api/Resource')
    expect(id).toBe(`hm://${uid}`)
    return json({type: 'document', document: {account: uid, path: '', metadata: {name: 'Seed home'}}})
  })
  expect(await resolveMention(server, `hm://${uid}/:profile`)).toMatchObject({
    kind: 'account',
    label: 'Eric',
    href: `hm://${person}/:profile`,
  })
  expect(await resolveMention(server, `hm://${uid}`)).toMatchObject({
    kind: 'document',
    label: 'Seed home',
    href: `hm://${uid}`,
  })
})

test('site aliases require same-origin Seed registration before becoming a canonical document link', async () => {
  mockFetch((url) => {
    expect(url.origin).toBe(site)
    if (url.pathname === '/hm/api/config') return Response.json({registeredAccountUid: uid})
    expect(url.pathname).toBe('/api/Resource')
    expect(url.searchParams.get('id')).toBe(`hm://${uid}/about`)
    return json({type: 'document', document: {account: uid, path: '/about', metadata: {name: 'About'}}})
  })
  for (const href of ['hm://site.test/about', 'https://site.test/about']) {
    expect(await resolveMention(server, href)).toMatchObject({label: 'About', href: `hm://${uid}/about`})
  }
})

test('unavailable, wrong-version and non-Seed links have no resolved mention', async () => {
  const fetch = mockFetch((url) => {
    if (url.pathname === '/hm/api/config') return new Response('', {status: 404})
    if (url.searchParams.get('id')?.includes(`v=${oldHead}`)) {
      return json({type: 'document', document: {version: newHead, metadata: {name: 'Wrong head'}}})
    }
    return json({type: 'not-found'})
  })
  expect(await resolveMention(server, `hm://${uid}/about?v=not-a-cid#part01`)).toBeNull()
  expect(await resolveMention(server, `hm://${uid}/:comments`)).toBeNull()
  expect(await resolveMention(server, 'mailto:hello@site.test')).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  expect(await resolveMention(server, `hm://${uid}/about?v=${oldHead}`)).toBeNull()
  expect(await resolveMention(server, `hm://${uid}/missing`)).toBeNull()
  expect(await resolveMention(server, 'https://site.test/story')).toBeNull()
})
