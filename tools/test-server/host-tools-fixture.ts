// Synthetic signed host documents for host-tools.test.contract. This UID is the
// existing unowned read fixture identity; neither host nor tool grants a writer.
const uid = 'z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB'
const appPath = '/tools-fixture-app'
const agentPath = '/tools-fixture-agent'
const version = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const newer = 'bafyreigdr56o6vhyt6wveb4bdnadzbfcs7hjymr4gsgbk6dpodkn7xk5ku'
const toolType = 'hm://hyper.media/tool'
const appRef = `hm://${uid}${appPath}`
const agentRef = `hm://${uid}${agentPath}`
export const hostToolFixture = {uid, appRef, agentRef, version, newer}

const hosts = [
  {path: appPath, ref: appRef, type: 'hm://hyper.media/app', name: 'Signed weather app', listed: 'forecast', unlisted: 'spare-forecast'},
  {path: agentPath, ref: agentRef, type: 'hm://hyper.media/agent', name: 'Signed research agent', listed: 'lookup', unlisted: 'spare-lookup'},
] as const
const api = (json: unknown) => Response.json({json})
const document = (path: string, name: string, type: string, content: unknown[] = [], revision = newer) => ({
  account: uid, path, version: revision, metadata: {name, type, summary: `${name} fixture contract`},
  updateTime: '2025-01-01T00:00:00Z', authors: [uid], content,
})

/** Only explicitly enumerated URLs are handled; other URLs keep existing routing. */
export function isHostToolFixture(url: URL): boolean {
  if (url.pathname === '/api/Query') {
    try {
      const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
      return hosts.some((host) => include?.space === uid && (include.path === host.path || include.path === `${host.path}/${host.listed}` || include.path === `${host.path}/${host.unlisted}`) && include.mode === 'Children')
    } catch { return false }
  }
  if (!['/api/Resource', '/api/DocumentInfo', '/api/ResourceMetadata'].includes(url.pathname)) return false
  const id = url.searchParams.get('id')?.split('?')[0]
  return hosts.some((host) => id === host.ref ||
    id === `${host.ref}/${host.listed}` || id === `${host.ref}/${host.unlisted}` ||
    id === `${host.ref}/not-a-tool` || id === `${host.ref}/retry-tool`)
}

export function readHostToolFixture(url: URL): Response {
  if (url.pathname === '/api/Query') {
    const [include] = JSON.parse(url.searchParams.get('includes') ?? '[]')
    const host = hosts.find((h) => include?.space === uid && include.path === h.path && include.mode === 'Children')
    if (!host) return api({results: []})
    return api({results: [
      {id: {uid, path: [host.path.slice(1), host.listed]}, metadata: {type: toolType, name: host.listed === 'forecast' ? 'Forecast tool' : 'Lookup tool', summary: 'Signed listed tool'}},
      {id: {uid, path: [host.path.slice(1), host.unlisted]}, metadata: {type: toolType, name: 'Unlisted companion', summary: 'Public but not declared by card'}},
      {id: {uid, path: [host.path.slice(1), 'not-a-tool']}, metadata: {type: 'hm://hyper.media/page', name: 'Not a tool'}},
      {id: {uid, path: [host.path.slice(1), 'private']}, visibility: 'PRIVATE', metadata: {type: toolType, name: 'Private tool'}},
    ]})
  }
  const id = url.searchParams.get('id') ?? ''
  const [ref, query] = id.split('?')
  const host = hosts.find((h) => ref === h.ref || ref?.startsWith(`${h.ref}/`))
  if (!host) return new Response('Unknown document', {status: 404})
  if (ref === `${appRef}/retry-tool` && url.pathname === '/api/Resource')
    return new Response('Fixture tool unavailable; Retry must not substitute another tool', {status: 503})
  const path = host.path + ref!.slice(host.ref.length)
  const name = ref === host.ref ? host.name : ref === `${host.ref}/${host.listed}` ?
    host.listed === 'forecast' ? 'Forecast tool' : 'Lookup tool' : 'Unlisted companion'
  const type = ref === host.ref ? host.type : ref === `${host.ref}/not-a-tool` ? 'hm://hyper.media/page' : toolType
  const pinned = query ? new URLSearchParams(query).get('v') : null
  if (pinned && pinned !== version) return new Response('Unknown version', {status: 404})
  const content = ref === host.ref ? [
    {block: {id: 'intro', type: 'Paragraph', text: `${host.name} signed fixture`}},
    {block: {id: 'listed-card', type: 'Embed', link: `${host.ref}/${host.listed}?v=${version}`, attributes: {view: 'Card'}}},
    ...(ref === appRef ? [{block: {id: 'retry-card', type: 'Embed', link: `${appRef}/retry-tool`, attributes: {view: 'Card'}}}] : []),
    {block: {id: 'not-tool-card', type: 'Embed', link: `${host.ref}/not-a-tool`, attributes: {view: 'Card'}}},
  ] : [{block: {id: 'description', type: 'Paragraph', text: `${name} signed fixture content`}}]
  const doc = document(path, pinned ? `${name} (pinned)` : name, type, content, pinned ?? newer)
  if (url.pathname === '/api/DocumentInfo') return api({type: 'document', id: {uid, path: path.slice(1).split('/')}, version: doc.version})
  if (url.pathname === '/api/ResourceMetadata') return api({metadata: doc.metadata})
  return api({type: 'document', document: doc})
}
