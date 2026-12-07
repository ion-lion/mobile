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
import {
  advertisedHostingServer, checkHosting, getPrivateKeys, normalizeHostingServer, publishHostingServer,
  publishPublic, runtimeDestination, startHosting, stopHosting, updateAppHosting, updatePrivate,
} from '../transport'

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
const checkBody = (r: unknown = null, allowed = true) => ({_: 'AppRunCheckResponse', run: r, allowed})
const current = () => true

test('hosting normalizes explicit bases and maps hostnames to the canonical API, never ambiguous targets', () => {
  expect(normalizeHostingServer('App.example')).toBe('https://app.example/hm/api/apps')
  expect(normalizeHostingServer(' localhost:4000 ')).toBe('http://localhost:4000/hm/api/apps')
  expect(normalizeHostingServer('https://app.test/prefix/')).toBe('https://app.test/prefix')
  for (const bad of ['https://', 'http://remote.test', 'https://a..b', 'https://a@b', 'http://127.1',
    'ftp://bad.test', 'host/path', '//host.test', 'https://example.test/a/%2e%2e/b', 'https://host.test?secret'])
    expect(normalizeHostingServer(bad)).toBe('')
})

test('advertisement reads the typed space root then its site config, never follows aliases or redirects', async () => {
  let config: unknown = {appEnvironmentUrl: 'https://app.example/hm/api/apps/', agentServerUrl: 'https://legacy.test'}
  const siteCalls: string[] = []
  const site = serve(r => { siteCalls.push(r.url); return Response.json(config) })
  const root = `hm://${account}`
  const doc = {account, path: '', metadata: {siteUrl: site}}
  let resource: unknown = {type: 'document', id: {id: root, uid: account, path: []}, document: doc}
  const server = serve(req => new URL(req.url).searchParams.get('id') === root
    ? Response.json(serialize(resource)) : new Response(null, {status: 400}))
  expect(await advertisedHostingServer(server, account)).toBe('https://app.example/hm/api/apps')
  config = {agentServerUrl: 'https://legacy.test'}
  expect(await advertisedHostingServer(server, account)).toBe('https://legacy.test')
  config = {}
  expect(await advertisedHostingServer(server, account)).toBe('')
  config = {appEnvironmentUrl: 'http://remote.test', agentServerUrl: 'https://legacy.test'}
  await expect(advertisedHostingServer(server, account)).rejects.toThrow('verify')
  for (const invalid of [{type: 'redirect', document: doc}, {type: 'document', document: {...doc, account: otherAccount}},
    {type: 'document', document: {...doc, path: '/child'}}, {type: 'document', id: {id: hostId}, document: doc}]) {
    resource = invalid
    await expect(advertisedHostingServer(server, account)).rejects.toThrow('verify')
  }
  resource = {type: 'document', document: {...doc, metadata: {}}}
  expect(await advertisedHostingServer(server, account)).toBe('')
  const redirect = serve(() => Response.redirect(site + '/leak', 307))
  resource = {type: 'document', document: {...doc, metadata: {siteUrl: redirect}}}
  await expect(advertisedHostingServer(server, account)).rejects.toThrow('verify')
  expect(siteCalls).toEqual(Array(4).fill(site + '/hm/api/config'))
})

test('signed hosting check reports scoped key names; refusal reason never copies server text', async () => {
  const denied = runtimeFixture(() => cb({...checkBody(null, false), reason: dummySecret}))
  const answer = await checkHosting(denied.args)
  expect(answer.allowed).toBe(false)
  expect(answer.reason).not.toContain(dummySecret)
  const f = runtimeFixture(() => cb(checkBody(run)))
  expect(await checkHosting(f.args)).toEqual({running: true, keys: ['existing'], allowed: true, reason: ''})
  expect(f.calls.map(a => a._)).toEqual(['CheckAppRun'])
  for (const malformed of [runBody(), checkBody({...run, spaceUid: otherAccount}), {...checkBody(), allowed: 'yes'},
    {...checkBody(run), privateConfig: {token: dummySecret}}]) {
    const bad = runtimeFixture(() => cb(malformed))
    await expect(checkHosting(bad.args)).rejects.toThrow('verify')
    expect(bad.calls).toHaveLength(1)
  }
})

test('hosting start accepts empty config; private app updates send only the changed keys via RunApp', async () => {
  const start = runtimeFixture(name => cb(name === 'CheckAppRun' ? checkBody() : runBody({...run, privateConfigKeys: []})))
  await startHosting({...start.args, patch: {}, isCurrent: current})
  expect(start.calls.map(a => a._)).toEqual(['CheckAppRun', 'RunApp'])
  expect(start.calls[1].privateConfig).toEqual({})
  const f = runtimeFixture(name => cb(runBody(name === 'GetAppRun' ? run : {...run, privateConfigKeys: ['existing', 'token']})))
  await updateAppHosting({...f.args, patch: {token: dummySecret}, isCurrent: current})
  expect(f.calls.map(a => a._)).toEqual(['GetAppRun', 'RunApp'])
  expect(f.calls[1].privateConfig).toEqual({token: dummySecret})
  expect(f.data()).not.toContain(dummySecret)
})

test('hosting mutations stop at a failed preflight or a missing owner key', async () => {
  for (const check of [checkBody(run), checkBody(null, false), checkBody({...run, appId: hostId + '-other'})]) {
    const f = runtimeFixture(() => cb(check))
    await expect(startHosting({...f.args, patch: {token: dummySecret}, isCurrent: current})).rejects.toThrow()
    expect(f.calls.map(a => a._)).toEqual(['CheckAppRun'])
  }
  const f = runtimeFixture(() => cb(checkBody(run)))
  removeKey(f.args.store, account)
  await expect(stopHosting({...f.args, isCurrent: current})).rejects.toThrow('owner')
  expect(f.calls).toEqual([])
})

test('a redirected RunApp is unconfirmed, never forwarded or retried', async () => {
  let received = 0
  const target = serve(() => { received++; return cb(runBody()) })
  const f = runtimeFixture(name => name === 'GetAppRun' ? cb(runBody()) : Response.redirect(target, 308))
  await expect(updateAppHosting({...f.args, patch: {token: dummySecret}, isCurrent: current})).rejects.toThrow('not confirmed')
  expect(received).toBe(0)
  expect(f.calls.map(a => a._)).toEqual(['GetAppRun', 'RunApp'])
})

test('app update requires a live preflight and fresh authority before any secret send', async () => {
  for (const preflight of [null, {...run, startedBy: otherAccount}, {...run, appId: `${hostId}-other`}]) {
    const f = runtimeFixture(() => cb(runBody(preflight)))
    await expect(updateAppHosting({...f.args, patch: {token: dummySecret}, isCurrent: current})).rejects.toThrow('active run')
    expect(f.calls.map(a => a._)).toEqual(['GetAppRun'])
  }
  for (const loseKey of [true, false]) {
    let active = true
    const f = runtimeFixture(() => {
      if (loseKey) removeKey(f.args.store, account)
      else active = false
      return cb(runBody())
    })
    await expect(updateAppHosting({...f.args, patch: {token: dummySecret}, isCurrent: () => active})).rejects.toThrow(loseKey ? 'owner' : 'changed')
    expect(f.calls.map(a => a._)).toEqual(['GetAppRun'])
  }
})

test('app update never retries ambiguous or refused RunApp and checks run continuity and merged keys', async () => {
  for (const reply of [cb(runBody({...run, createdAt: now, updatedAt: now, privateConfigKeys: ['existing', 'token']})),
    cb(runBody({...run, privateConfigKeys: ['token']})), cb(runBody()), cb({error: dummySecret}, 403), new Response(dummySecret)]) {
    const f = runtimeFixture(name => name === 'GetAppRun' ? cb(runBody()) : reply)
    await expect(updateAppHosting({...f.args, patch: {token: dummySecret}, isCurrent: current})).rejects.toThrow('not confirmed')
    expect(f.calls.map(a => a._)).toEqual(['GetAppRun', 'RunApp'])
  }
})

test('stop requires exactly {_: AppRunResponse, run: null}', async () => {
  for (const reply of [runBody(null), runBody(run), {_: 'AppRunResponse'}, {run: null}, {...runBody(null), reason: dummySecret}]) {
    const f = runtimeFixture(name => cb(name === 'CheckAppRun' ? checkBody(run) : reply))
    const attempt = stopHosting({...f.args, isCurrent: current})
    if (Object.keys(reply).length === 2 && reply.run === null) await expect(attempt).resolves.toBeUndefined()
    else await expect(attempt).rejects.toThrow('not confirmed')
    expect(f.calls.map(a => a._)).toEqual(['CheckAppRun', 'StopApp'])
  }
})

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
    hostingDestination?: string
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
                        ...(options.hostingDestination ? {appEnvironmentUrl: options.hostingDestination} : {}),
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

test('hosting publishes only appEnvironmentUrl and verifies its value before reporting success', async () => {
  const destination = 'https://app.example/node/hm/api/apps'
  const f = await publicFixture({hostingDestination: destination})
  await publishHostingServer({...f.args, destination})
  expect(f.errors).toEqual([])
  expect(f.calls).toEqual(['/api/ListChanges', '/api/Resource', '/api/PublishBlobs', '/api/Resource'])
  expect(f.blobs[0].body).toEqual({opCount: 1, ops: [{type: 'SetAttributes', attrs: [{key: ['appEnvironmentUrl'], value: destination}]}]})
  expect(f.blobs[1].visibility).toBe('Private')
  const wrong = await publicFixture({hostingDestination: 'https://different.example'})
  await expect(publishHostingServer({...wrong.args, destination})).rejects.toThrow('not confirmed')
  const no = await publicFixture()
  await expect(publishHostingServer({...no.args, destination, document: {...no.args.document, metadata: {type: agent}}})).rejects.toThrow('changed')
  await expect(publishHostingServer({...no.args, destination: 'http://remote.test'})).rejects.toThrow('verified')
  expect(no.calls).toEqual([])
})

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
