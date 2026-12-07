import {afterEach, expect, test} from 'bun:test'
import {decode, encode} from '../../crypto/cbor'
import {keyPairFromPrivateKey, principalFromEd25519, verifyBlob} from '../../crypto/index'
import {saveKey} from '../../identity/index'
import {sources} from '../sources'

// Only fetch is mocked. Envelopes, local keys and signed publication blobs use the real implementations.
const pair = keyPairFromPrivateKey(new Uint8Array(32).fill(11))
const account = pair.accountId
const path = '/agents/demo'
const id = `hm://${account}${path}`
const context = 'trail:one'
const base = 'https://runtime.invalid/hm/api/agents'
const server = 'https://documents.invalid'
const now = 1800000000000
const genesis = 'bafyreid7yfnulrdqkkj4as6zrtciaxaj44rhhyiihqvhfksj6wtfociwfi'
const signing = keyPairFromPrivateKey(new Uint8Array(32).fill(12)).accountId
const httpFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = httpFetch
})
function fixture() {
  const data = new Map<string, string>()
  const store = {
    get: (k: string) => data.get(k) ?? null,
    set: (k: string, v: string) => {
      data.set(k, v)
    },
    forget: (k: string) => {
      data.delete(k)
    },
  }
  saveKey(store, pair, 'Owner', now)
  const agent = {id, account, accessRole: 'owner', definition: {signingKey: 'key'}}
  const sibling = {id: `${id}-sibling`, account, accessRole: 'owner', definition: {signingKeys: [] as string[]}}
  const identities = [
    {name: 'key', accountId: signing},
    {name: 'alias', accountId: signing},
  ]
  const document = {
    account,
    path,
    genesis,
    version: genesis,
    generationInfo: {generation: '17', genesis},
    metadata: {type: 'hm://hyper.media/agent', name: 'Old', agentServerUrl: base},
    visibility: 'PUBLIC',
  }
  const res = {type: 'document', id: {uid: account, path: ['agents', 'demo']}, document}
  const calls: string[] = [],
    writes: string[] = [],
    blobs: any[][] = []
  const state = {agents: [agent, sibling] as any[], hook: (_op: string): Response | void => {}, afterPublish: () => {}}
  const cbor = (value: any) => new Response(encode(value) as BodyInit)
  globalThis.fetch = (async (u: any, init: any) => {
    const url = new URL(u)
    if (url.href === `${base}/message`) {
      const envelope = decode<any>(init.body)
      expect(init.redirect).toBe('error')
      expect(envelope.account).toEqual(principalFromEd25519(pair.publicKey))
      expect(verifyBlob(init.body)).toBe(true)
      const {action} = envelope
      expect(action.ts).toBe(now)
      calls.push(action._)
      if (action.agentId) expect(action.agentId).toBe(id)
      if (['DeleteAgent', 'UpdateSigningIdentity'].includes(action._)) writes.push(action._)
      const injected = state.hook(action._)
      if (injected) return injected
      switch (action._) {
        case 'GetAgent':
          return cbor({_: 'GetAgentResponse', agent: state.agents.find((a) => a.id === id) ?? null})
        case 'ListSessions':
          return cbor({_: 'ListSessionsResponse', sessions: []})
        case 'ListAgents':
          return cbor({_: 'ListAgentsResponse', agents: state.agents})
        case 'ListSigningIdentities':
          return cbor({_: 'ListSigningIdentitiesResponse', identities})
        case 'UpdateSigningIdentity':
          expect(action.name).toBe('key')
          return cbor({_: 'UpdateSigningIdentityResponse', identity: {...identities[0], label: action.label}})
        case 'DeleteAgent':
          state.agents = state.agents.filter((a) => a.id !== action.agentId)
          return cbor({_: 'DeleteAgentResponse', agentId: id})
      }
    }
    expect(url.origin).toBe(server)
    const op = url.pathname.slice('/api/'.length)
    calls.push(op)
    if (op === 'PublishBlobs') writes.push(op)
    const injected = state.hook(op)
    if (injected) return injected
    if (op === 'Resource' || op === 'ListChanges') {
      expect(init.cache).toBe('no-store')
      expect(url.searchParams.get(op === 'Resource' ? 'id' : 'targetId')).toBe(id)
      return Response.json({
        json: op === 'Resource' ? res : {latestVersion: document.version, changes: [{id: genesis, deps: []}]},
      })
    }
    if (op === 'PublishBlobs') {
      const request = decode<any>(init.body)
      const batch = request.blobs.map((b: any) => {
        expect(verifyBlob(b.data)).toBe(true)
        const blob = decode<any>(b.data)
        expect(blob.signer).toEqual(principalFromEd25519(pair.publicKey))
        return blob
      })
      blobs.push(batch)
      const ref = batch.at(-1)
      expect(ref.path).toBe(path)
      expect(ref.genesisBlob.toString()).toBe(genesis)
      expect(ref.generation).toBe(17)
      if (!ref.heads.length) res.type = 'tombstone'
      else {
        expect(ref.heads[0].toString()).toBe(request.blobs[0].cid)
        document.metadata.name = batch[0].body.ops[0].attrs[0].value
        document.version = ref.heads[0].toString()
      }
      state.afterPublish()
      return Response.json({json: {}})
    }
    throw new Error(`Unexpected request: ${url}`)
  }) as typeof fetch
  const args = [base, account, context, id, base, server]
  return {
    state,
    agent,
    sibling,
    identities,
    document,
    res,
    calls,
    writes,
    blobs,
    args,
    inspect: () => (sources.agentsMountInspect as any)([...args, now], store),
    write: (op: string, name = '', token = '') =>
      (sources.agentsMountWrite as any)([...args, op, name, token, now], store),
    live: () => (sources.agentsDocument as any)([base, account, context, id, base, true, 1, now], store),
  }
}

test('the signed page exposes management separately from reader/writer chat access', async () => {
  const f = fixture()
  expect(await f.live()).toMatchObject({canManage: true, canChat: true})
  for (const role of ['reader', 'writer', 'chatter', undefined]) {
    if (role === undefined) delete (f.agent as any).accessRole
    else f.agent.accessRole = role
    expect(await f.live()).toMatchObject({canManage: false, canChat: role !== 'reader'})
  }
  f.agent.accessRole = 'owner'
  f.agent.account = signing
  expect((await f.live()).canManage).toBe(false)
})
for (const kind of ['dedicated', 'shared', 'none'])
  test(`${kind} rename signs only the mount title, updates only a dedicated account`, async () => {
    const f = fixture()
    if (kind === 'shared') f.sibling.definition.signingKeys = ['alias']
    if (kind === 'none') f.agent.definition = {} as any
    const shown = await f.inspect()
    expect(shown).toMatchObject({context, kind, title: 'Old', error: ''})
    expect(f.writes).toEqual([])
    expect(await f.write('rename', '  New  ', shown.token)).toEqual({
      context,
      kind: 'renamed',
      token: '',
      title: 'New',
      error: '',
    })
    expect(f.writes).toEqual(kind === 'dedicated' ? ['PublishBlobs', 'UpdateSigningIdentity'] : ['PublishBlobs'])
    const [change, ref] = f.blobs[0]!
    expect(change.body.ops).toEqual([{type: 'SetAttributes', attrs: [{key: ['name'], value: 'New'}]}])
    expect(change.deps[0].toString()).toBe(genesis)
    expect(ref.heads).toHaveLength(1)
  })
test('stale sharing, route token or revision requires a fresh Save; invalid names never publish', async () => {
  const f = fixture(),
    shown = await f.inspect()
  for (const name of ['  ', ' Old ', '🪴'.repeat(65)])
    expect((await f.write('rename', name, shown.token)).error).toBeTruthy()
  f.args[2] = 'another route'
  expect((await f.write('rename', 'New', shown.token)).kind).toBe('changed')
  f.args[2] = context
  f.sibling.definition.signingKeys = ['alias']
  expect((await f.write('rename', 'New', shown.token)).kind).toBe('changed')
  f.sibling.definition.signingKeys = []
  f.document.metadata.name = 'External edit'
  expect((await f.write('rename', 'New', shown.token)).kind).toBe('changed')
  expect(f.writes).toEqual([])
})
test('unresolved sharing and ambiguous identity names never claim dedicated', async () => {
  const f = fixture()
  f.sibling.definition.signingKeys = ['missing']
  expect((await f.inspect()).kind).toBe('')
  f.sibling.definition.signingKeys = []
  f.identities.push({name: 'key', accountId: account})
  expect((await f.inspect()).kind).toBe('')
  expect(f.writes).toEqual([])
})
test('submit rejects changed owner, redirected, replaced, pinned, or foreign mounts without writes', async () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => {
      f.agent.account = signing
    },
    (f) => {
      f.agent.accessRole = 'writer'
    },
    (f) => {
      f.res.type = 'redirect'
    },
    (f) => {
      f.document.path = '/'
    },
    (f) => {
      f.res.id.uid = signing
    },
    (f) => {
      f.document.metadata.type = 'ordinary'
    },
    (f) => {
      f.document.metadata.agentServerUrl = 'https://foreign.invalid'
    },
    (f) => {
      f.args[3] += '?v=' + genesis
    },
    (f) => {
      f.args[3] = `hm://${account}`
    },
    (f) => {
      f.args[4] += '?foreign'
    },
  ] as Array<(f: ReturnType<typeof fixture>) => void>) {
    const f = fixture(),
      {token} = await f.inspect()
    mutate(f)
    expect((await f.write('rename', 'New', token)).kind).toBe('')
    expect((await f.write('delete')).kind).toBe('')
    expect(f.writes).toEqual([])
  }
})
test('delete confirms exact runtime deletion and tombstone, with sibling and signing account untouched', async () => {
  const f = fixture()
  f.sibling.definition.signingKeys = ['alias']
  expect(await f.write('delete')).toEqual({context, kind: 'deleted', token: '', title: 'Old', error: ''})
  expect(f.writes).toEqual(['DeleteAgent', 'PublishBlobs'])
  expect(f.state.agents).toEqual([f.sibling])
  expect(f.blobs[0]).toHaveLength(1)
  expect(f.blobs[0]![0]).toMatchObject({type: 'Ref', heads: []})
  expect(f.blobs[0]![0].redirect).toBeUndefined()
})
test('ambiguous runtime response, remount and ambiguous publication reconcile both sides, never auto-replay', async () => {
  for (const fault of ['lost ack', 'wrong ack', 'remount', 'tombstone failure', 'wrong tombstone']) {
    const f = fixture()
    f.state.hook = (op) => {
      if (op === 'DeleteAgent') {
        if (fault === 'lost ack') {
          f.state.agents = [f.sibling]
          throw new Error('timeout')
        }
        if (fault === 'wrong ack') return new Response(encode({_: 'DeleteAgentResponse', agentId: f.sibling.id}))
        if (fault === 'remount') f.document.generationInfo.generation = '18'
      }
      if (op === 'PublishBlobs' && fault === 'tombstone failure') return new Response(null, {status: 503})
    }
    if (fault === 'wrong tombstone')
      f.state.afterPublish = () => {
        f.res.id.path = ['other']
      }
    expect(await f.write('delete')).toMatchObject({context, kind: 'partial'})
    expect(f.writes).toEqual(
      ['tombstone failure', 'wrong tombstone'].includes(fault) ? ['DeleteAgent', 'PublishBlobs'] : ['DeleteAgent'],
    )
    expect(f.calls.slice(-2)).toEqual(['Resource', 'ListAgents'])
  }
})
test('a new sibling or unconfirmed account response after title publication never reports success', async () => {
  for (const fault of ['new sibling', 'wrong label']) {
    const f = fixture(),
      {token} = await f.inspect()
    if (fault === 'new sibling')
      f.state.afterPublish = () => {
        f.sibling.definition.signingKeys = ['alias']
      }
    else
      f.state.hook = (op) => {
        if (op === 'UpdateSigningIdentity')
          return new Response(encode({_: 'UpdateSigningIdentityResponse', identity: f.identities[0]}))
      }
    expect(await f.write('rename', 'New', token)).toMatchObject({kind: 'partial'})
    expect(f.writes).toEqual(fault === 'new sibling' ? ['PublishBlobs'] : ['PublishBlobs', 'UpdateSigningIdentity'])
  }
})

test('an explicit server denial is not partial; a positive ack without removal does not authorize a tombstone', async () => {
  for (const denied of [true, false]) {
    const f = fixture()
    f.state.hook = (op) => {
      if (op === 'DeleteAgent')
        return denied
          ? new Response(encode({_: 'Error', message: 'Owner required.'}), {status: 403})
          : new Response(encode({_: 'DeleteAgentResponse', agentId: id}))
    }
    const result = await f.write('delete')
    expect(result.kind).toBe(denied ? '' : 'partial')
    expect(result.error).toBeTruthy()
    expect(f.writes).toEqual(['DeleteAgent'])
  }
})

test('concurrent submissions for the same mount dispatch only one runtime delete', async () => {
  const f = fixture()
  const [first, second] = await Promise.all([f.write('delete'), f.write('delete')])
  expect(first.kind).toBe('deleted')
  expect(second.error).toContain('in progress')
  expect(f.writes).toEqual(['DeleteAgent', 'PublishBlobs'])
})
