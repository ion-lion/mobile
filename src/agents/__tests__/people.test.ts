import {afterEach, expect, spyOn, test} from 'bun:test'
import {cidFromBytes, verifyBlob} from '../../crypto/blob'
import {decode, encode} from '../../crypto/cbor'
import {keyPairFromPrivateKey, principalToString, verify} from '../../crypto/primitives'
import {saveKey, type SecretStore} from '../../identity/index'
import {sources} from '../sources'

const docServer = 'https://documents.invalid'
const path = '/agents/nora'
const now = 1_800_000_000_123
const pair = (n: number) => keyPairFromPrivateKey(new Uint8Array(32).fill(n))
const space = pair(1)
const operator = pair(2)
const guest = pair(3).accountId
const agentKey = pair(4).accountId
const docOnly = pair(5).accountId
const agentId = `hm://${space.accountId}${path}`
let visit = 0

function makeStore() {
  const data = new Map<string, string>()
  const store: SecretStore = {
    get: (key) => data.get(key) ?? null,
    set: (key, value) => {
      data.set(key, value)
    },
    forget: (key) => {
      data.delete(key)
    },
  }
  saveKey(store, space, 'space owner', 0)
  saveKey(store, operator, 'runtime owner', 0)
  return store
}

type Role = 'owner' | 'writer' | 'reader'
const member = (accountId: string, role: Role, status: 'accepted' | 'pending' = 'accepted') => ({
  accountId,
  role,
  status,
  createdAt: now,
  updatedAt: now,
})
const cap = (delegate: string, id: string, grantPath = path) => ({
  id,
  account: space.accountId,
  path: grantPath,
  delegate,
  role: 'WRITER',
})
const json = (value: unknown) => Response.json({json: value})
const cbor = (value: unknown) =>
  new Response(encode(value) as BodyInit, {headers: {'Content-Type': 'application/cbor'}})

type Action = {_: string; ts: number; agentId?: string; accountId?: string; role?: 'reader' | 'writer'}
type Envelope = {
  type: string
  protocol: number
  account: Uint8Array
  signer: Uint8Array
  sig: Uint8Array
  action: Action
}
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function fixture(account = space.accountId, runtimeOwner = account, base = 'https://runtime.invalid') {
  const context = [base, account, `people-visit-${++visit}`, agentId, docServer] as const
  const store = makeStore()
  const detail = {
    _: 'GetAgentResponse',
    agent: {
      id: agentId,
      account: runtimeOwner,
      accessRole: runtimeOwner === account ? 'owner' : 'reader',
      definition: {},
      publicRead: false,
      publicChat: false,
    },
  }
  const roster = {
    _: 'ListAgentCollaboratorsResponse',
    agentId,
    publicRead: false,
    publicChat: false,
    collaborators: [member(runtimeOwner, 'owner'), ...(account === runtimeOwner ? [] : [member(account, 'reader')])],
  }
  const grants: ReturnType<typeof cap>[] = []
  const posted: Envelope[] = []
  const published: Uint8Array[] = []
  const docRequests: URL[] = []
  const state = {
    detail,
    roster,
    grants,
    posted,
    published,
    docRequests,
    identities: [] as {name: string; accountId: string}[],
    docStatus: 200,
    onWrite: (_action: Action): Response => cbor({_: 'Ok'}),
    onPublish: (_data: Uint8Array): Response => new Response(null, {status: 503}),
    read: (enabled = true) => sources.agentsPeople!([...context, enabled, now], store),
    change: (op: string, uid = '', role = '', value = false) =>
      sources.agentsPeopleChange!([...context, op, uid, role, value, now], store),
    search: (query: string) => sources.agentsPeopleSearch!([docServer, query], store),
    actions: () => posted.map(({action}) => action._),
    connect: () =>
      sources.agentsSessionStream!(
        [
          base,
          account,
          'people-clock',
          true,
          now,
          {
            owner: `${base}|${account}`,
            sessionId: 'people-clock',
            agentId,
            title: '',
            parentId: '',
            rows: [],
            text: '',
            phase: '',
            status: 'idle',
            connection: 'Loaded',
            error: '',
            revision: 0,
          },
        ],
        store,
      ),
  }
  spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    if (url.href === base.replace('https:', 'wss:') + '/agents/ws') {
      const {exactStream} = init as RequestInit & {exactStream(event: unknown): void}
      exactStream({type: 'message', data: JSON.stringify({_: 'connected', connectedAt: now + 60_000})})
      return new Response()
    }
    if (url.href === `${base}/api/message`) {
      const envelope = decode<Envelope>(init!.body as Uint8Array)
      posted.push(envelope)
      switch (envelope.action._) {
        case 'GetAgent':
          return cbor(detail)
        case 'ListAgentCollaborators':
          return cbor(roster)
        case 'ListSigningIdentities':
          return cbor({_: 'ListSigningIdentitiesResponse', identities: state.identities})
        default:
          return state.onWrite(envelope.action)
      }
    }
    if (url.origin !== docServer) throw new Error(`Unexpected request: ${url}`)
    docRequests.push(url)
    switch (url.pathname) {
      case '/api/ListCapabilities':
        return state.docStatus === 200 ? json({capabilities: grants}) : new Response(null, {status: state.docStatus})
      case '/api/Account':
        return json({type: 'account-not-found'})
      case '/api/PublishBlobs': {
        const {blobs} = decode<{blobs: {data: Uint8Array}[]}>(init!.body as Uint8Array)
        published.push(blobs[0]!.data)
        return state.onPublish(blobs[0]!.data)
      }
      case '/api/MentionCandidates':
        return json([
          {type: 'account', id: {uid: guest}, title: 'Nora'},
          {type: 'document', id: {uid: docOnly}, title: 'Nora'},
          {type: 'account', id: {uid: docOnly}, title: 'Unrelated'},
        ])
      default:
        throw new Error(`Unexpected request: ${url}`)
    }
  })
  return state
}

test('People is idle when disabled and keeps runtime, document, and signing access distinct', async () => {
  const f = fixture(operator.accountId)
  expect(await f.read(false)).toMatchObject({status: 'idle'})
  expect(f.posted).toBeEmpty()
  expect(f.docRequests).toBeEmpty()
  f.detail.agent.definition = {signingKeys: ['nora']}
  f.identities.push({name: 'nora', accountId: agentKey})
  f.roster.collaborators.push(member(guest, 'reader'))
  f.grants.push(cap(agentKey, 'agent-key'), cap(docOnly, 'parent', '/agents'))
  const result = await f.read()
  expect(result).toMatchObject({
    status: 'ready',
    owner: true,
    spaceOwner: false,
    writersAvailable: true,
    scope: 'document',
  })
  expect(result.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({uid: operator.accountId, role: 'owner', documentWriter: false}),
      expect.objectContaining({uid: guest, role: 'reader', documentWriter: false}),
      expect.objectContaining({uid: docOnly, role: 'document', documentWriter: true}),
    ]),
  )
  expect(f.actions()).toContain('ListSigningIdentities')
  expect(f.docRequests.find((u) => u.pathname.endsWith('/ListCapabilities'))?.searchParams.get('targetId')).toBe(
    agentId,
  )
  f.identities.length = 0
  expect(await f.read()).toMatchObject({status: 'ready', scope: 'unavailable'})
})

test('space ownership is not runtime ownership, and runtime ownership cannot publish a space grant', async () => {
  const f = fixture(space.accountId, operator.accountId)
  expect(await f.read()).toMatchObject({status: 'ready', owner: false, spaceOwner: true})
  expect((await f.change('invite', guest, 'writer')).error).toBeTruthy()
  expect(f.actions()).not.toContain('InviteAgentCollaborator')
  expect(f.published).toBeEmpty()

  const runtime = fixture(operator.accountId)
  runtime.onWrite = (action) => {
    runtime.roster.collaborators.push(member(action.accountId!, 'writer', 'pending'))
    return cbor({_: 'InviteAgentCollaboratorResponse', collaborator: runtime.roster.collaborators.at(-1)})
  }
  const result = await runtime.change('invite', guest, 'writer')
  expect(result).toMatchObject({owner: true, spaceOwner: false, retryUid: '', error: ''})
  expect(result.rows.find((row) => row.uid === guest)).toMatchObject({
    role: 'writer',
    pending: true,
    documentWriter: false,
  })
  expect(runtime.published).toBeEmpty()
})

test('rejects mismatched agents, malformed flags, and rosters without a valid accepted owner', async () => {
  const f = fixture()
  const attempts = [
    () => {
      f.detail.agent.id = agentId + '-other'
    },
    () => {
      f.roster.agentId = agentId + '-other'
    },
    () => {
      Object.assign(f.roster, {publicRead: 'false'})
    },
    () => {
      Object.assign(f.roster, {publicChat: true})
    },
    () => {
      f.roster.collaborators = [member(space.accountId, 'owner', 'pending')]
    },
    () => {
      f.roster.collaborators = [member(guest, 'owner')]
    },
    () => {
      f.roster.collaborators = [member(guest, 'reader')]
    },
  ]
  for (const damage of attempts) {
    f.detail.agent.id = agentId
    Object.assign(f.roster, {
      agentId,
      publicRead: false,
      publicChat: false,
      collaborators: [member(space.accountId, 'owner')],
    })
    damage()
    const read = await f.read()
    expect(read).toMatchObject({status: 'error', owner: false, scope: 'unavailable', rows: []})
    expect(read.error).toBeTruthy()
    expect((await f.change('invite', guest, 'reader')).error).toBeTruthy()
  }
  expect(f.actions()).not.toContain('InviteAgentCollaborator')
})

test('an acknowledgement or timeout is not success without a matching readback', async () => {
  const f = fixture()
  const invite = member(guest, 'reader', 'pending')
  f.onWrite = () => cbor({_: 'InviteAgentCollaboratorResponse', collaborator: invite})
  const falseAck = await f.change('invite', guest, 'reader')
  expect(falseAck.error).toBeTruthy()
  expect(falseAck.message).toBe('')
  expect(falseAck.rows.some((row) => row.uid === guest)).toBe(false)
  expect(f.actions().slice(-3)).toEqual(['InviteAgentCollaborator', 'GetAgent', 'ListAgentCollaborators'])

  f.onWrite = () => {
    throw new Error('Request timed out')
  }
  const lost = await f.change('invite', guest, 'reader')
  expect(lost.error).toContain('timed out')
  expect(lost.message).toBe('')

  f.onWrite = () => {
    f.roster.collaborators.push(invite)
    throw new Error('Request timed out after commit')
  }
  const committed = await f.change('invite', guest, 'reader')
  expect(committed.error).toBe('')
  expect(committed.message).toBeTruthy()
  expect(committed.rows.find((row) => row.uid === guest)).toMatchObject({role: 'reader', pending: true})
  expect(f.actions().filter((action) => action === 'InviteAgentCollaborator')).toHaveLength(3)
})

test.each(['writer', 'reader'] as const)(
  'grant retry rechecks the current %s role and never re-invites',
  async (currentRole) => {
    const f = fixture()
    f.onWrite = () => {
      const collaborator = member(guest, 'writer', 'pending')
      f.roster.collaborators.push(collaborator)
      return cbor({_: 'InviteAgentCollaboratorResponse', collaborator})
    }
    const partial = await f.change('invite', guest, 'writer')
    expect(partial).toMatchObject({status: 'ready', retryUid: guest})
    expect(partial.message).toBeTruthy()
    expect(partial.error).toBeTruthy()
    expect(partial.rows.find((row) => row.uid === guest)).toMatchObject({role: 'writer', documentWriter: false})
    expect(f.published).toHaveLength(1)
    expect(await f.read()).toMatchObject({retryUid: guest})

    f.roster.collaborators[1] = member(guest, currentRole)
    f.onPublish = (data) => {
      const cid = cidFromBytes(data).toString()
      f.grants.push(cap(guest, cid))
      return json({cids: [cid]})
    }
    const retry = await f.change('grant', guest, 'writer')
    expect(f.actions().filter((action) => action === 'InviteAgentCollaborator')).toHaveLength(1)
    if (currentRole === 'reader') {
      expect(retry.error).toBeTruthy()
      expect(f.published).toHaveLength(1)
      return
    }
    expect(retry).toMatchObject({status: 'ready', retryUid: '', error: ''})
    expect(retry.rows.find((row) => row.uid === guest)).toMatchObject({role: 'writer', documentWriter: true})
    expect(f.published).toHaveLength(2)
    expect(verifyBlob(f.published[1]!)).toBe(true)
    expect(decode(f.published[1]!)).toMatchObject({type: 'Capability', role: 'WRITER', path})
  },
)

test('public toggles confirm both flags and sign mutations with the caller timestamp', async () => {
  const f = fixture(space.accountId, space.accountId, 'https://clock-runtime.invalid')
  await f.connect()
  expect((await f.change('chat', '', '', true)).error).toBeTruthy()
  expect(f.actions()).not.toContain('SetAgentPublicChat')
  f.roster.publicRead = f.roster.publicChat = true
  f.onWrite = () => {
    f.roster.publicRead = f.roster.publicChat = false
    return cbor({_: 'SetAgentPublicChatResponse', agent: f.detail.agent})
  }
  // Chat reached the requested value, but the unrelated read flag changed as well.
  expect((await f.change('chat')).error).toBeTruthy()
  f.roster.publicRead = f.roster.publicChat = true
  f.onWrite = () =>
    cbor({_: 'SetAgentPublicReadResponse', agent: {...f.detail.agent, publicRead: false, publicChat: false}})
  const falseAck = await f.change('read')
  expect(falseAck).toMatchObject({publicRead: true, publicChat: true, message: ''})
  expect(falseAck.error).toBeTruthy()
  f.onWrite = () => {
    f.roster.publicRead = f.roster.publicChat = false
    return cbor({_: 'SetAgentPublicReadResponse', agent: f.detail.agent})
  }
  expect(await f.change('read')).toMatchObject({publicRead: false, publicChat: false, error: ''})
  const write = f.posted.findLast(({action}) => action._ === 'SetAgentPublicRead')!
  expect(write).toMatchObject({type: 'AgentsAction', protocol: 3, action: {agentId, publicRead: false, ts: now}})
  expect(principalToString(write.account)).toBe(space.accountId)
  expect(principalToString(write.signer)).toBe(space.accountId)
  expect(verify(space.publicKey, encode({...write, sig: new Uint8Array(64)}), write.sig)).toBe(true)
})

test('unavailable document access does not turn a verified runtime roster into an empty one', async () => {
  const f = fixture()
  f.docStatus = 503
  const snapshot = await f.read()
  expect(snapshot).toMatchObject({status: 'ready', writersAvailable: false, scope: 'unavailable'})
  expect(snapshot.error).toBeTruthy()
  expect(snapshot.rows.find((row) => row.uid === space.accountId)?.role).toBe('owner')
})

test('People search uses the account-only endpoint and echoes the original query', async () => {
  const f = fixture()
  expect(await f.search(' nora ')).toEqual({
    query: ' nora ',
    server: docServer,
    accounts: [{uid: guest, name: 'Nora', icon: ''}],
    error: '',
  })
  expect(f.docRequests[0]?.searchParams.get('mode')).toBe('account')
  expect(f.docRequests[0]?.searchParams.get('query')).toBe('nora')
  expect(f.posted).toBeEmpty()
})

test('role changes preserve acceptance; remove and cancel target the right state and leave document grants alone', async () => {
  const f = fixture()
  f.roster.collaborators.push(member(guest, 'writer'))
  f.grants.push(cap(guest, 'original-grant'))
  f.onWrite = (action) => {
    if (action._ === 'InviteAgentCollaborator') {
      f.roster.collaborators[1] = member(guest, action.role!)
      return cbor({_: 'InviteAgentCollaboratorResponse', collaborator: f.roster.collaborators[1]})
    }
    f.roster.collaborators.splice(1, 1)
    return cbor({_: 'RemoveAgentCollaboratorResponse', agentId, accountId: guest})
  }
  const changed = await f.change('role', guest, 'reader')
  expect(changed.rows.find((r) => r.uid === guest)).toMatchObject({
    role: 'reader',
    pending: false,
    documentWriter: true,
  })
  expect(changed.error).toBe('')
  expect((await f.change('cancel', guest)).error).toBeTruthy()
  const removed = await f.change('remove', guest)
  expect(removed.error).toBe('')
  expect(removed.rows.find((r) => r.uid === guest)?.role).toBe('document')
  f.roster.collaborators.push(member(guest, 'reader', 'pending'))
  expect((await f.change('remove', guest)).error).toBeTruthy()
  expect((await f.change('cancel', guest)).error).toBe('')
  expect(f.actions().filter((a) => a === 'RemoveAgentCollaborator')).toHaveLength(2)
  expect(f.published).toBeEmpty()
})

test('a private agent checks only the signed caller’s invitations to distinguish invited from denied', async () => {
  const x = fixture()
  Object.assign(x.detail, {_: 'Error', message: 'Agent not found'})
  // The transport maps the runtime error envelope to an exception.
  x.onWrite = ({_}) => cbor({_: _ + 'Response', invites: [{agentId}]})
  expect(await x.read()).toMatchObject({status: 'invited', owner: false, rows: []})
  x.onWrite = ({_}) => cbor({_: _ + 'Response', invites: [{agentId: agentId + '-other'}]})
  expect(await x.read()).toMatchObject({status: 'denied', owner: false, rows: []})
  x.onWrite = () => cbor({_: 'Error', message: 'Temporarily offline'})
  expect(await x.read()).toMatchObject({status: 'error', error: 'Could not check invitations: Temporarily offline'})
})
