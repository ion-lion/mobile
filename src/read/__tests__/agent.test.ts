import {afterEach, expect, spyOn, test} from 'bun:test'
import {agentSignerFromSeed} from '../../agents/envelope'
import {decode, encode} from '../../crypto/cbor'
import {verify} from '../../crypto/primitives'
import {loadAgentDocument, loadAgentProfile} from '../agent'

const makeSigner = (byte: number) => agentSignerFromSeed(new Uint8Array(32).fill(byte))
const uid = makeSigner(1).accountId
const otherUid = makeSigner(2).accountId
const profileUid = makeSigner(3).accountId
const server = 'https://seed.test'
const agentServerUrl = 'https://runtime.test/hm/api/agents'
const agentId = `hm://${uid}/agents/demo`
const path = ['agents', 'demo']
const metadata = {type: 'hm://hyper.media/agent', agentServerUrl, agentId: `hm://${otherUid}/wrong`}
const emptyProfile = {agentProfileHref: '', agentProfileName: ''}
const emptyDocument = {agentId: '', agentServerUrl: '', agentCards: [], ...emptyProfile}
const viewerKey = makeSigner(4)
const now = 1_800_000_000_000
const viewer = {serverUrl: `${agentServerUrl}/`, signer: viewerKey, accountId: viewerKey.accountId, now}
const mount = {agentId, agentServerUrl}
const card = (link: string, view = 'Card') => ({block: {id: 'card', type: 'Embed', link, attributes: {view}}})
const child = (slug: string, kind: string, name?: string) => ({
  id: {uid, path: [...path, slug]},
  metadata: {type: `hm://hyper.media/${kind}`, name},
})

let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

test('only a typed document at its actual resolved path gets a versionless agent identity', async () => {
  fetchSpy = spyOn(globalThis, 'fetch')
  expect(await loadAgentDocument(server, uid, path, {metadata: {agentServerUrl}})).toEqual(emptyDocument)
  expect(await loadAgentDocument(server, uid, path, {metadata, account: otherUid})).toEqual(emptyDocument)
  for (const url of ['javascript:foo', 'https://a@runtime.test', `${agentServerUrl}?`, `${agentServerUrl}#frag`]) {
    expect(await loadAgentDocument(server, uid, path, {metadata: {...metadata, agentServerUrl: url}})).toEqual({
      ...emptyDocument, agentId,
    })
  }
  expect(await loadAgentDocument(server, uid, path, {metadata})).toEqual({...emptyDocument, ...mount})
  expect(fetchSpy).not.toHaveBeenCalled()
})

test('only signed top-level Card embeds of typed direct children show up, in signed order', async () => {
  const results = [
    child('page', 'page', 'Read me'), child('trigger', 'trigger'), child('app', 'app', 'App'), child('tool', 'tool'),
    child('unlisted', 'tool'), child('inline', 'tool'), child('nested', 'tool'), child('wrong-kind', 'agent'),
    {...child('private', 'tool'), visibility: 'RESOURCE_VISIBILITY_PRIVATE'},
    {...child('redirect', 'page'), redirectInfo: {target: agentId}},
    {...child('foreign', 'tool'), id: {uid: otherUid, path: [...path, 'foreign']}},
    {...child('deep', 'page'), id: {uid, path: [...path, 'inner', 'deep']}},
  ]
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    expect(url.origin + url.pathname).toBe(`${server}/api/Query`)
    expect(JSON.parse(url.searchParams.get('includes')!)).toEqual([{space: uid, path: '/agents/demo', mode: 'Children'}])
    return Response.json({json: {results}})
  })
  const doc = {account: uid, path: '/agents/demo', metadata, content: [
    card(`${agentId}/app`), card(`${agentId}/tool`), card(`${agentId}/tool`), card(`${agentId}/page`),
    card(`${agentId}/trigger`), card(`${agentId}/inline`, 'Content'),
    {block: {id: 'p', type: 'Paragraph'}, children: [card(`${agentId}/nested`)]},
    card(`${agentId}/wrong-kind`), card(`${agentId}/private`), card(`${agentId}/redirect`),
    card(`${agentId}/foreign`), card(`hm://${otherUid}/agents/demo/foreign`), card(`${agentId}/inner/deep`),
  ]}
  const result = await loadAgentDocument(server, uid, path, doc)
  expect(result.agentCards).toEqual([['tool', 'tool'], ['page', 'Read me'], ['trigger', 'trigger'], ['app', 'App']].map(
    ([kind, title]) => {
      const id = `${uid}/agents/demo/${kind}`
      return {id, href: `/d/${encodeURIComponent(`@read:${server}|hm://${id}`)}`, title, kind}
    },
  ))
  expect(fetchSpy).toHaveBeenCalledTimes(1)
  fetchSpy.mockImplementation(async () => new Response(null, {status: 503}))
  expect(await loadAgentDocument(server, uid, path, doc)).toEqual({...emptyDocument, ...mount})
})

const cbor = (value: unknown, status = 200) => new Response(encode(value) as BodyInit, {status})
const definition = {name: 'Demo agent', signingKey: 'primary', signingKeys: ['secondary', 'primary']}
const detail = (overrides = {}) => ({_: 'GetAgentResponse', agent: {id: agentId, account: uid, accessRole: 'reader', definition, ...overrides}})
const identities = {_: 'ListSigningIdentitiesResponse', identities: [
  {name: 'secondary', accountId: otherUid}, {name: 'primary', accountId: profileUid},
]}

test('profile resolves the primary signing identity through two viewer-signed reads to the configured base', async () => {
  const actions: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    expect(url).toBe(`${agentServerUrl}/message`)
    expect(init).toMatchObject({method: 'POST', redirect: 'error'})
    const envelope = decode<any>(init!.body as Uint8Array)
    expect(envelope.action).toMatchObject({agentId, ts: now})
    expect(envelope.account).toEqual(viewerKey.publicKey)
    expect(verify(viewerKey.publicKey.subarray(2), encode({...envelope, sig: new Uint8Array(64)}), envelope.sig)).toBe(true)
    actions.push(envelope.action._)
    return cbor(envelope.action._ === 'GetAgent' ? detail() : identities)
  })
  expect(await loadAgentProfile(mount, viewer)).toEqual({agentProfileHref: `/a/${profileUid}`, agentProfileName: 'primary'})
  expect(actions).toEqual(['GetAgent', 'ListSigningIdentities'])
})

test('document metadata cannot choose where to send a signed request or choose the viewer', async () => {
  fetchSpy = spyOn(globalThis, 'fetch')
  for (const url of ['https://evil.test/hm/api/agents', 'https://runtime.test/elsewhere', `${agentServerUrl}?`]) {
    expect(await loadAgentProfile({...mount, agentServerUrl: url}, viewer)).toEqual(emptyProfile)
  }
  expect(await loadAgentProfile(mount, {...viewer, signer: null})).toEqual(emptyProfile)
  expect(await loadAgentProfile(mount, {...viewer, accountId: otherUid})).toEqual(emptyProfile)
  expect(await loadAgentProfile({...mount, agentId: `${agentId}#block`}, viewer)).toEqual(emptyProfile)
  expect(fetchSpy).not.toHaveBeenCalled()
})

test('a denied, mismatched or role-less shared GetAgent never starts a signing identity lookup', async () => {
  fetchSpy = spyOn(globalThis, 'fetch')
  for (const response of [cbor({_: 'Error'}, 404), cbor(detail({id: `${agentId}/elsewhere`})), cbor({
    _: 'GetAgentResponse', agent: {id: agentId, account: uid, definition},
  })]) {
    fetchSpy.mockClear().mockResolvedValueOnce(response)
    expect(await loadAgentProfile(mount, viewer)).toEqual(emptyProfile)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  }
})

test('an ambiguous or malformed primary identity never falls back to the mount owner or another key', async () => {
  fetchSpy = spyOn(globalThis, 'fetch')
  for (const list of [
    [{name: 'secondary', accountId: otherUid}],
    [{name: 'primary', accountId: otherUid}, {name: 'primary', accountId: profileUid}],
    [{name: 'primary', accountId: `${profileUid}/not-a-profile`}],
  ]) {
    fetchSpy.mockResolvedValueOnce(cbor(detail())).mockResolvedValueOnce(cbor({...identities, identities: list}))
    expect(await loadAgentProfile(mount, viewer)).toEqual(emptyProfile)
  }
})
