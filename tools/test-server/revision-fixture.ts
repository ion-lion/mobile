// A newer change and the latest document body must not appear in the archived history.
export const uid = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
export const id = `hm://${uid}/revision-fixture`
export const genesis = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
export const pinned = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
export const latest = 'bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq'
const change = (id: string, deps: string[], message: string) => ({id, deps, message, author: uid, createTime: '2026-01-01T00:00:00Z'})
export function revisionFixture(url: URL) {
  for (const path of ['revision-fixture', 'revision-incomplete']) {
    const ref = `hm://${uid}/${path}`
    const pin = `${ref}?v=${pinned}`
    const key = url.searchParams.get('id')
    if (url.pathname === '/api/Resource' && (key === ref || key === pin)) {
      const version = key === ref ? latest : pinned
      return Response.json({json: {type: 'document', id: {uid, path: [path], id: ref, version: key === ref ? null : pinned},
        document: {account: uid, path: '/' + path, version, genesis, metadata: {name: 'Document, not history'},
          content: [{block: {id: 'body', type: 'Paragraph', text: key === ref ? 'Latest body' : 'Archived body'}}]}}})
    }
    if (url.pathname === '/api/ListChanges' && url.searchParams.get('targetId') === pin) {
      const changes = [change(latest, [pinned], 'Later correction'), change(pinned, [genesis], 'Archived observation')]
      if (path !== 'revision-incomplete') changes.push(change(genesis, [], 'First observation'))
      return Response.json({json: {latestVersion: latest, changes}})
    }
  }
}
