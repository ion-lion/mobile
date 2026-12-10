// A newer change and the latest document body must not appear in the archived history.
export const uid = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
export const id = `hm://${uid}/revision-fixture`
export const genesis = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
export const pinned = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
export const latest = 'bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq'
const change = (id: string, deps: string[], message: string) => ({id, deps, message, author: uid, createTime: '2026-01-01T00:00:00Z'})
export function revisionFixture(url: URL) {
  const key = url.searchParams.get('id')
  if (url.pathname === '/api/Resource' && (key === id || key === `${id}?v=${pinned}`)) {
    const version = key === id ? latest : pinned
    return Response.json({json: {type: 'document', id: {uid, path: ['revision-fixture'], id, version: key === id ? null : version},
      document: {account: uid, path: '/revision-fixture', version, genesis, metadata: {name: 'Document, not history'},
        content: [{block: {id: 'body', type: 'Paragraph', text: key === id ? 'Latest body' : 'Archived body'}}]}}})
  }
  if (url.pathname === '/api/ListChanges' && [pinned, latest].some(v => url.searchParams.get('targetId') === `${id}?v=${v}`))
    return Response.json({json: {latestVersion: latest, changes: [change(latest, [pinned], 'Later correction'),
      change(pinned, [genesis], 'Archived observation'), change(genesis, [], 'First observation')]}})
}
