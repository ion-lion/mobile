import {afterEach, expect, spyOn, test} from 'bun:test'
import {cidFromBytes, verifyBlob} from '../../crypto/blob'
import {decode} from '../../crypto/cbor'
import {keyPairFromPrivateKey} from '../../crypto/primitives'
import {saveKey, type SecretStore} from '../../identity/index'
import {
  agentWriteScopeOf,
  grantDocumentWriter,
  loadDocumentPeople,
  loadPeopleAccount,
  searchPeopleAccounts,
} from '../people-doc'

const owner = keyPairFromPrivateKey(new Uint8Array(32).fill(1))
const account = owner.accountId
const delegate = keyPairFromPrivateKey(new Uint8Array(32).fill(2)).accountId
const server = 'https://fixture.invalid'
const agent = `hm://${account}/agents/nora`
const ts = 1730000000000
// Pinned desktop blobs.createCapability with the fixture keys, millisecond timestamp, and path above.
const desktopCid = 'bafyreie7pti4h4ynqe44qy6eieldpphxb2axtrzwrljsuevaxo75b5od5y'
const cap = (path: string, id: string) => ({id, account, path, delegate, role: 'WRITER'})
const json = (data: unknown) => Response.json({json: data})
const fetchMock = () => spyOn(globalThis, 'fetch')
afterEach(() => {
  fetchMock().mockRestore()
})

function store(withKey = true): SecretStore {
  const data = new Map<string, string>()
  const value = {
    get: (k: string) => data.get(k) ?? null,
    set: (k: string, v: string) => {
      data.set(k, v)
    },
    forget: (k: string) => {
      data.delete(k)
    },
  }
  if (withKey) saveKey(value, owner, 'owner', 0)
  return value
}

test('one path query returns direct and inherited grants, not prefix siblings or other spaces', async () => {
  const http = fetchMock().mockResolvedValue(
    json({
      capabilities: [
        cap('/agents/nora', 'direct'),
        cap('/agents', 'parent'),
        cap('/agent', 'prefix'),
        cap('/agents/nora/sub', 'child'),
        {...cap('', 'foreign'), account: delegate},
        {...cap('/agents', 'exact'), isExact: true},
        {...cap('', 'otherRole'), role: 'FUTURE'},
      ],
    }),
  )
  const people = await loadDocumentPeople(server, agent)
  expect(new URL(String(http.mock.calls[0]![0])).searchParams.get('targetId')).toBe(agent)
  expect(people.map((g) => g.id)).toEqual(['direct', 'parent', '_owner'])
  expect(agentWriteScopeOf(people, [delegate], agent)).toBe('document')
  expect(agentWriteScopeOf(people, [], agent)).toBe('none')
  expect(agentWriteScopeOf([...people, {...people[0]!, path: ''}], [delegate], agent)).toBe('space')
})

test('publish bytes match desktop and the new CID must appear in ListCapabilities', async () => {
  const http = fetchMock()
    .mockResolvedValueOnce(json({capabilities: []}))
    .mockResolvedValueOnce(json({cids: [desktopCid]}))
    .mockResolvedValueOnce(json({capabilities: [cap('/agents/nora', desktopCid)]}))
  const grants = await grantDocumentWriter(server, agent, delegate, account, store(), ts + 0.75)
  const [url, request] = http.mock.calls[1]!
  expect(url).toBe(server + '/api/PublishBlobs')
  expect(request?.method).toBe('POST')
  expect(new Headers(request?.headers).get('Content-Type')).toBe('application/cbor')
  const {blobs} = decode<{blobs: {data: Uint8Array}[]}>(request!.body as Uint8Array)
  expect(blobs.length).toBe(1)
  expect(verifyBlob(blobs[0]!.data)).toBe(true)
  expect(cidFromBytes(blobs[0]!.data).toString()).toBe(desktopCid)
  expect(grants[0]).toEqual({uid: delegate, role: 'writer', account, path: '/agents/nora', id: desktopCid})
})

test('refuses broader, ambiguous or unauthorized grants before network access', async () => {
  const http = fetchMock().mockImplementation(async () => {
    throw new Error('unexpected request')
  })
  for (const [id, selected, keys, reason] of [
    [agent, delegate, store(), 'Only the owner'],
    [agent, account, store(false), 'signing key'],
    [`hm://${account}`, account, store(), 'whole space'],
    [agent + '?v=other', account, store(), 'plain agent document'],
    [`hm://${account}/agents/%2F`, account, store(), 'plain agent document'],
  ] as const)
    await expect(grantDocumentWriter(server, id, delegate, selected, keys, ts)).rejects.toThrow(reason)
  expect(http).not.toHaveBeenCalled()
})

test('does not issue a duplicate when access is inherited', async () => {
  const http = fetchMock().mockResolvedValue(json({capabilities: [cap('', 'spaceWriter')]}))
  const current = await grantDocumentWriter(server, agent, delegate, account, store(), ts)
  expect(http).toHaveBeenCalledTimes(1)
  expect(agentWriteScopeOf(current, [delegate], agent)).toBe('space')
})

test('HTTP success alone never confirms access', async () => {
  fetchMock()
    .mockResolvedValueOnce(json({capabilities: []}))
    .mockResolvedValueOnce(json({cids: [desktopCid]}))
    .mockResolvedValueOnce(json({capabilities: []}))
  await expect(grantDocumentWriter(server, agent, delegate, account, store(), ts)).rejects.toThrow('not confirmed')
})

test('account picker ignores documents; profile lookup never swaps the selected UID for an alias', async () => {
  const http = fetchMock()
    .mockResolvedValueOnce(
      json([
        {type: 'account', id: {uid: delegate}, title: 'Nora', icon: ''},
        {type: 'document', id: {uid: account}, title: 'Not a profile'},
        {type: 'account', id: {uid: account}, title: 'Unrelated suggestion'},
      ]),
    )
    .mockResolvedValueOnce(json({type: 'account', id: {uid: account}, metadata: {name: 'Nora'}}))
  expect(await searchPeopleAccounts(server, ' nora ', account)).toEqual([{uid: delegate, name: 'Nora', avatar: ''}])
  expect(new URL(String(http.mock.calls[0]![0])).searchParams.get('mode')).toBe('account')
  expect(await loadPeopleAccount(server, delegate)).toEqual({uid: delegate, name: 'Nora', avatar: ''})
})
