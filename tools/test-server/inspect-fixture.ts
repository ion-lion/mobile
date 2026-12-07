// Synthetic graph and raw objects; no account key, network proxy, or write route.
const uid = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
const address = `hm://${uid}/inspect-fixture`
const genesis = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const left = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
const right = 'bafyreifzfjxxmf4t5crvuvkpufpm4argcbv6wmjheun6xqojfukhbrwltq'
const version = `${left}.${right}`
const change = (id: string, deps: string[]) => ({id, deps, author: uid, createTime: '2025-01-01T00:00:00Z', ops: []})
const api = (json: unknown) => Response.json({json})

export function inspectFixture(req: Request, url: URL): Response | undefined {
  const id = url.searchParams.get('id')
  const target = url.searchParams.get('targetId') ?? ''
  const cid = url.searchParams.get('cid')
  const fixture = id === `${address}?v=${version}` || id === address || target.includes(address) ||
    (url.pathname === '/api/GetCID' && [left, right, genesis].includes(cid ?? ''))
  if (!fixture) return
  if (req.method !== 'GET') return new Response(null, {status: 405})
  switch (url.pathname) {
    case '/api/Resource':
      return api({type: 'document', id: {id: address, uid, path: ['inspect-fixture'], version}, document: {
        account: uid, path: '/inspect-fixture', version, genesis, metadata: {name: 'Inspector fixture'},
        authors: [uid], content: [{block: {type: 'Paragraph', id: 'signed', text: 'Pinned fixture content'}}],
      }})
    case '/api/ListChanges':
      return api({changes: [change(left, [genesis]), change(right, [genesis]), change(genesis, [])], latestVersion: version})
    case '/api/GetCID':
      return cid === genesis ? new Response(null, {status: 404}) : api({value: {deps: [{'/': genesis}], signature: {'/': {bytes: 'AAE'}}}})
    case '/api/ListComments':
      return api({comments: [], authors: {}})
    case '/api/ListCapabilities':
      return api({capabilities: [{delegate: uid, role: 'WRITER', path: '/inspect-fixture', label: 'Example grant', id: right}]})
    case '/api/ListCitations':
      return api({citations: []})
  }
}
