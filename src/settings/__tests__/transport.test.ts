import {afterEach, expect, test} from 'bun:test'
import {decode, encode} from '@ipld/dag-cbor'
import {serialize} from 'superjson'
import {
  cidFromBytes,
  createChange,
  createChangeOps,
  keyPairFromPrivateKey,
  principalToString,
  signerFromKeyPair,
  verifyBlob,
} from '../../crypto/index'
import {removeKey, saveKey, type SecretStore} from '../../identity'
import {getPrivateKeys, publishPublic, runtimeDestination, updatePrivate} from '../transport'

const now = 1_800_000_000_321
const pair = keyPairFromPrivateKey(new Uint8Array(32).fill(17))
const account = pair.accountId
const otherAccount = keyPairFromPrivateKey(new Uint8Array(32).fill(23)).accountId
const hostId = `hm://${account}/weather`
const app = 'hm://hyper.media/app'
const agent = 'hm://hyper.media/agent'
const dummySecret = 'dummy-fixture-secret-never-in-an-error-or-output'
const cbor = 'application/cbor'
function fixtureStore() {
  let raw: string | null = null
  let writes = 0
  const store: SecretStore = {
    get() {
      return raw
    },
    set(_name, data) {
      raw = data
      writes++
    },
    forget() {
      raw = null
      writes++
    },
  }
  saveKey(store, pair, 'Fixture key', now - 1000)
  return {store, writes: () => writes, data: () => raw}
}
const close: (() => void)[] = []
afterEach(() => {
  for (const stop of close.splice(0)) stop()
})
function serve(handler: (r: Request) => Response | Promise<Response>) {
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handler})
  close.push(() => {
    void server.stop(true)
  })
  return server.url.origin
}
const cb = (body: unknown, status = 200) => new Response(encode(body), {status, headers: {'Content-Type': cbor}})
const run = {
  appId: hostId,
  spaceUid: account,
  startedBy: account,
  privateConfigKeys: ['existing'],
  createdAt: now - 100,
  updatedAt: now - 50,
}
const runBody = (r: unknown = run) => ({_: 'AppRunResponse', run: r})

function runtimeFixture(handle: (name: string, request: any) => Response = () => cb(runBody())) {
  const calls: any[] = []
  const errors: unknown[] = []
  const origin = serve(async (req) => {
    try {
      expect(new URL(req.url).pathname).toBe('/node/hm/api/apps/message')
      expect(req.method).toBe('POST')
      expect(req.headers.get('content-type')).toBe(cbor)
      expect(req.headers.get('accept')).toBe(cbor)
      const bytes = new Uint8Array(await req.arrayBuffer())
      expect(verifyBlob(bytes)).toBe(true)
      const envelope: any = decode(bytes)
      expect(Object.keys(envelope).sort()).toEqual(['account', 'action', 'protocol', 'sig', 'signer', 'type'])
      expect(envelope.type).toBe('AgentsAction')
      expect(envelope.protocol).toBe(4)
      expect(principalToString(envelope.account)).toBe(account)
      expect(principalToString(envelope.signer)).toBe(account)
      expect(envelope.action.appId).toBe(hostId)
      expect(envelope.action.ts).toBe(now)
      calls.push(envelope.action)
      return handle(envelope.action._, req)
    } catch (error) {
      errors.push(error)
      return new Response(null, {status: 500})
    }
  })
  const fixture = fixtureStore()
  return {
    ...fixture,
    calls,
    errors,
    args: {store: fixture.store, now: now + 0.75, account, hostId, destination: origin + '/node/hm/api/apps'},
  }
}

const docMeta = (type: string, meta = {}) => ({metadata: {type, ...meta}})

test('transport uses only explicit metadata, desktop precedence and the correct host kind', () => {
  expect(
    runtimeDestination(
      'app',
      docMeta(app, {
        appEnvironmentUrl: 'https://runtime.test/install/hm/api/apps/',
        agentServerUrl: 'https://legacy.test',
      }),
    ),
  ).toBe('https://runtime.test/install/hm/api/apps')
  expect(runtimeDestination('agent', docMeta(agent, {agentServerUrl: 'https://runtime.test/hm/api/agents'}))).toBe(
    'https://runtime.test/hm/api/agents',
  )
  expect(
    runtimeDestination('app', docMeta(app, {siteUrl: 'https://site.test', appServerUrl: 'https://global.test'})),
  ).toBe('')
  expect(runtimeDestination('agent', docMeta(app, {appEnvironmentUrl: 'https://runtime.test'}))).toBe('')
  expect(
    runtimeDestination('tool', docMeta('hm://hyper.media/tool', {appEnvironmentUrl: 'https://runtime.test'})),
  ).toBe('')
  for (const unsafe of [
    null,
    123,
    'http://runtime.test',
    'https://user:secret@runtime.test',
    'https://runtime.test/?',
    'https://runtime.test/#',
    'https://runtime.test/a/../b',
    'https://runtime.test/a%2Fapi',
    'https://runtime.test\\other.test',
    'https:///runtime.test',
    'https://runtime.test/a//b',
    'http://127.1:123',
  ]) {
    expect(
      runtimeDestination('app', docMeta(app, {appEnvironmentUrl: unsafe, agentServerUrl: 'https://legacy.test'})),
    ).toBe('')
  }
})

test('transport signs GetAppRun with milliseconds and sends a private patch only to UpdateAppPrivateConfig', async () => {
  const f = runtimeFixture((name) =>
    cb(
      runBody(
        name === 'GetAppRun'
          ? run
          : {
              ...run,
              privateConfigKeys: ['existing', 'token', 'enabled'],
              updatedAt: now,
            },
      ),
    ),
  )
  expect(await getPrivateKeys(f.args)).toEqual(['existing'])
  expect(await updatePrivate({...f.args, patch: {token: dummySecret, enabled: false}, isCurrent: () => true})).toEqual([
    'existing',
    'token',
    'enabled',
  ])
  expect(f.calls).toEqual([
    {_: 'GetAppRun', appId: hostId, ts: now},
    {_: 'GetAppRun', appId: hostId, ts: now},
    {_: 'UpdateAppPrivateConfig', appId: hostId, ts: now, privateConfig: {token: dummySecret, enabled: false}},
  ])
  expect(f.errors).toEqual([])
  expect(f.writes()).toBe(1)
  expect(f.data()).not.toContain(dummySecret)
})

test('transport never retries or uses RunApp after a refused or stopped private write', async () => {
  for (const status of [400, 403, 409, 500]) {
    const f = runtimeFixture((name) =>
      name === 'GetAppRun' ? cb(runBody()) : cb({_: 'Error', message: dummySecret}, status),
    )
    try {
      await updatePrivate({...f.args, patch: {token: dummySecret}, isCurrent: () => true})
      throw new Error('Expected no success')
    } catch (error) {
      expect(String(error)).toMatch(/refused|not confirmed/)
      expect(String(error)).not.toContain(dummySecret)
    }
    expect(f.calls.map((a) => a._)).toEqual(['GetAppRun', 'UpdateAppPrivateConfig'])
    expect(f.errors).toEqual([])
  }
})

test('transport rejects host, space, starting-account and local-account mismatches before any secret send', async () => {
  for (const actual of [
    null,
    {...run, appId: `${hostId}-different`},
    {...run, spaceUid: otherAccount},
    {...run, startedBy: otherAccount},
  ]) {
    const f = runtimeFixture(() => cb(runBody(actual)))
    await expect(updatePrivate({...f.args, patch: {token: dummySecret}, isCurrent: () => true})).rejects.toThrow(
      'active run',
    )
    expect(f.calls.map((a) => a._)).toEqual(['GetAppRun'])
  }
  const f = runtimeFixture()
  await expect(getPrivateKeys({...f.args, account: otherAccount})).rejects.toThrow('owner')
  await expect(getPrivateKeys({...f.args, hostId: `${hostId}?l`})).rejects.toThrow('owner')
  await expect(getPrivateKeys({...f.args, store: {get: () => null, set() {}, forget() {}}})).rejects.toThrow('owner')
  expect(f.calls).toEqual([])
})

test('transport rejects malformed and value-bearing replies without emitting their contents', async () => {
  for (const actual of [
    {...run, privateConfig: {token: dummySecret}},
    {...run, privateConfigKeys: ['existing', 'existing']},
    {...run, createdAt: '1800000000'},
    {...run, privateConfigKeys: [{token: dummySecret}]},
  ]) {
    const f = runtimeFixture(() => cb(runBody(actual)))
    await expect(getPrivateKeys(f.args)).rejects.toThrow('Could not verify')
  }
  for (const actual of [
    {...run, privateConfigKeys: ['token'], createdAt: run.createdAt + 1},
    {...run, privateConfigKeys: ['token', dummySecret]},
    {...run, privateConfigKeys: ['existing']},
    {...run, startedBy: otherAccount},
  ]) {
    const f = runtimeFixture((name) => cb(runBody(name === 'GetAppRun' ? run : actual)))
    await expect(updatePrivate({...f.args, patch: {token: dummySecret}, isCurrent: () => true})).rejects.toThrow(
      'not confirmed',
    )
    expect(f.calls.map((a) => a._)).toEqual(['GetAppRun', 'UpdateAppPrivateConfig'])
  }
})

test('transport rechecks local key and the active form immediately before a secret send', async () => {
  let checks = 0
  const f = runtimeFixture()
  await expect(updatePrivate({...f.args, patch: {token: dummySecret}, isCurrent: () => ++checks < 3})).rejects.toThrow(
    'changed',
  )
  expect(checks).toBe(3)
  expect(f.calls.map((a) => a._)).toEqual(['GetAppRun'])
  const removed = runtimeFixture(() => {
    removeKey(removed.store, account)
    return cb(runBody())
  })
  await expect(updatePrivate({...removed.args, patch: {token: dummySecret}, isCurrent: () => true})).rejects.toThrow(
    'owner',
  )
  expect(removed.calls.map((a) => a._)).toEqual(['GetAppRun'])
})

test('transport never lets fetch forward a signed read or secret patch through a 307 or 308', async () => {
  let redirected = 0
  const other = serve(() => {
    redirected++
    return cb(runBody())
  })
  for (const onRead of [true, false]) {
    const f = runtimeFixture((name) =>
      onRead || name !== 'GetAppRun' ? Response.redirect(other + '/unexpected', onRead ? 307 : 308) : cb(runBody()),
    )
    await expect(updatePrivate({...f.args, patch: {token: dummySecret}, isCurrent: () => true})).rejects.toThrow()
    expect(f.calls.map((a) => a._)).toEqual(onRead ? ['GetAppRun'] : ['GetAppRun', 'UpdateAppPrivateConfig'])
    expect(f.errors).toEqual([])
  }
  expect(redirected).toBe(0)
})

async function publicFixture(
  options: {
    visibility?: string
    badHistory?: boolean
    confirm?: 'stale' | 'wrongPath' | 'wrongVisibility' | 'wrongValue'
    reject?: boolean
  } = {},
) {
  const signer = signerFromKeyPair(pair)
  const first = await createChange(
    createChangeOps({timestampMs: now - 100, ops: [{type: 'SetAttributes', attrs: [{key: ['type'], value: app}]}]})
      .unsignedBytes,
    signer,
  )
  const genesis = first.cid.toString()
  const [a, b] = await Promise.all(
    ['a', 'b'].map(async (value) =>
      createChange(
        createChangeOps({
          timestampMs: now - 99,
          genesisCid: first.cid,
          deps: [first.cid],
          depth: 1,
          ops: [{type: 'SetAttributes', attrs: [{key: ['heading', value], value}]}],
        }).unsignedBytes,
        signer,
      ),
    ),
  )
  const heads = [b.cid.toString(), a.cid.toString()]
  const document = {
    account,
    path: '/weather',
    genesis,
    version: heads.join('.'),
    generationInfo: {generation: 42n, genesis},
    metadata: {type: app, name: 'Weather', publicConfig: {units: 'F', obsolete: 'remove', preserved: true}},
  }
  let published = ''
  const calls: string[] = []
  const blobs: any[] = []
  const errors: unknown[] = []
  const visibility = options.visibility ?? 'PRIVATE'
  const store = fixtureStore().store
  const server = serve(async (req) => {
    const url = new URL(req.url)
    calls.push(url.pathname)
    try {
      switch (url.pathname) {
        case '/api/ListChanges':
          expect(url.searchParams.get('targetId')).toBe(hostId)
          return Response.json(
            serialize({
              latestVersion: heads.toReversed().join('.'),
              changes: [
                {id: heads[0], deps: [genesis]},
                {id: heads[1], deps: [genesis]},
                {id: genesis, deps: options.badHistory ? [heads[0]] : []},
              ],
            }),
          )
        case '/api/Resource': {
          expect(url.searchParams.get('id')).toBe(hostId)
          const confirmed = published && options.confirm !== 'stale'
          return Response.json(
            serialize({
              type: 'document',
              id: {id: hostId, uid: account, path: ['weather'], version: null, latest: true},
              document: {
                ...document,
                visibility: confirmed && options.confirm === 'wrongVisibility' ? 'PUBLIC' : visibility,
                path: confirmed && options.confirm === 'wrongPath' ? '/another' : document.path,
                ...(confirmed
                  ? {
                      version: published,
                      metadata: {
                        ...document.metadata,
                        publicConfig: {units: options.confirm === 'wrongValue' ? 'F' : 'C', preserved: true, on: false},
                      },
                    }
                  : {}),
              },
            }),
          )
        }
        case '/api/PublishBlobs': {
          expect(req.method).toBe('POST')
          expect(req.headers.get('content-type')).toBe(cbor)
          const body: any = decode(new Uint8Array(await req.arrayBuffer()))
          expect(body.blobs).toHaveLength(2)
          for (const {data} of body.blobs) {
            expect(verifyBlob(data)).toBe(true)
            const decoded: any = decode(data)
            expect(principalToString(decoded.signer)).toBe(account)
            expect(decoded.ts).toBe(now)
            blobs.push(decoded)
          }
          published = cidFromBytes(body.blobs[0].data).toString()
          expect(body.blobs[0].cid).toBe(published)
          expect(blobs[1].heads.map(String)).toEqual([published])
          return options.reject
            ? new Response('dummy error detail', {status: 403})
            : Response.json(serialize({cids: [published]}))
        }
      }
    } catch (error) {
      errors.push(error)
    }
    return new Response(null, {status: 500})
  })
  return {
    blobs,
    calls,
    errors,
    genesis,
    heads,
    args: {
      account,
      hostId,
      now: now + 0.75,
      store,
      server,
      document,
      patch: {units: 'C', obsolete: null, on: false},
      isCurrent: () => true,
    },
  }
}

test('transport signs only exact publicConfig operations, preserves heads, generation and visibility, and verifies the published document', async () => {
  for (const isPrivate of [true, false]) {
    const f = await publicFixture({visibility: isPrivate ? 'PRIVATE' : 'PUBLIC'})
    await expect(publishPublic(f.args)).resolves.toBeUndefined()
    expect(f.errors).toEqual([])
    expect(f.calls).toEqual(['/api/ListChanges', '/api/Resource', '/api/PublishBlobs', '/api/Resource'])
    const [change, ref] = f.blobs
    expect(change.type).toBe('Change')
    expect(change.genesis.toString()).toBe(f.genesis)
    expect(change.deps.map(String)).toEqual(f.heads.toSorted())
    expect(change.depth).toBe(2)
    expect(change.body).toEqual({
      opCount: 3,
      ops: [
        {type: 'SetAttributes', attrs: [{key: ['publicConfig', 'units'], value: 'C'}]},
        {type: 'SetAttributes', attrs: [{key: ['publicConfig', 'obsolete'], value: null}]},
        {type: 'SetAttributes', attrs: [{key: ['publicConfig', 'on'], value: false}]},
      ],
    })
    expect(ref.type).toBe('Ref')
    expect(ref.generation).toBe(42)
    expect(ref.path).toBe('/weather')
    expect(ref.genesisBlob.toString()).toBe(f.genesis)
    expect(ref.visibility).toBe(isPrivate ? 'Private' : undefined)
    expect(ref.space).toBeUndefined()
    expect(ref.capability).toBeUndefined()
  }
})

test('transport does not publish on stale form, incomplete history, unknown visibility or mismatched authority', async () => {
  let checks = 0
  const stale = await publicFixture()
  await expect(publishPublic({...stale.args, isCurrent: () => ++checks < 3})).rejects.toThrow('changed')
  expect(checks).toBe(3)
  expect(stale.calls).toEqual(['/api/ListChanges', '/api/Resource'])
  const badHistory = await publicFixture({badHistory: true})
  await expect(publishPublic(badHistory.args)).rejects.toThrow('history')
  expect(badHistory.calls).toEqual(['/api/ListChanges'])
  const unknownVisibility = await publicFixture({visibility: 'other'})
  await expect(publishPublic(unknownVisibility.args)).rejects.toThrow('visibility')
  expect(unknownVisibility.calls).toEqual(['/api/ListChanges', '/api/Resource'])
  const wrong = await publicFixture()
  await expect(publishPublic({...wrong.args, account: otherAccount})).rejects.toThrow('owner')
  await expect(publishPublic({...wrong.args, document: {...wrong.args.document, path: '/elsewhere'}})).rejects.toThrow(
    'changed',
  )
  expect(wrong.calls).toEqual([])
})

test('transport reports only sanitized refusal or unconfirmed public state after a publish attempt', async () => {
  for (const confirm of ['stale', 'wrongPath', 'wrongVisibility', 'wrongValue'] as const) {
    const f = await publicFixture({confirm})
    await expect(publishPublic(f.args)).rejects.toThrow('not confirmed')
    expect(f.calls.filter((s) => s === '/api/PublishBlobs')).toHaveLength(1)
    expect(f.errors).toEqual([])
  }
  const reject = await publicFixture({reject: true})
  await expect(publishPublic(reject.args)).rejects.toThrow('server refused')
  expect(reject.calls).toEqual(['/api/ListChanges', '/api/Resource', '/api/PublishBlobs'])
})
