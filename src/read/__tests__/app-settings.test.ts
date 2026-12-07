import {base64} from '@scure/base'
import {afterEach, describe, expect, test} from 'bun:test'
import {CID} from 'multiformats/cid'
import {cidFromBytes, keyPairFromPrivateKey, principalFromEd25519, sign, verifyBlob} from '../../crypto/index'
import {decode, encode} from '../../crypto/cbor'
import {removeKey, saveKey, type SecretStore} from '../../identity/index'
import {loadAppSettings, saveAppSettings, type AppSettingsDraft, type AppSettingsTarget} from '../app-settings'

const SERVER = 'https://reader.example.test'
const HOST = 'https://runtime.example.test'
const NOW = 1700000000123
// Deterministic throwaway keys; never use device identities or a real server in this suite.
const owner = keyPairFromPrivateKey(new Uint8Array(32).fill(1))
const writer = keyPairFromPrivateKey(new Uint8Array(32).fill(2))
const stranger = keyPairFromPrivateKey(new Uint8Array(32).fill(3))
const principal = (key: typeof owner) => principalFromEd25519(key.publicKey)
const path = '/apps/weather'
const appId = `hm://${owner.accountId}${path}`
const toolId = `${appId}/lookup`
const type = (kind: string) => `hm://hyper.media/${kind}`
const cid = (value: unknown) => cidFromBytes(encode(value)).toString()
const genesis = cid({fixture: 'app genesis'})
const parent = cid({fixture: 'parent'})
const heads = [cid({fixture: 'first head'}), cid({fixture: 'second head'})].sort()
const version = heads.join('.')
const history = {
  latestVersion: version,
  changes: [
    {id: heads[0]!, deps: [parent]},
    {id: heads[1]!, deps: [genesis]},
    {id: parent, deps: [genesis]},
    {id: genesis, deps: []},
  ],
}
const generationInfo = {generation: '42'}
const target = (account = owner.accountId): AppSettingsTarget => ({
  server: SERVER,
  appId,
  account,
  version,
  pinned: false,
})

function localStore(...keys: (typeof owner)[]): SecretStore {
  const secrets = new Map<string, string>()
  const store: SecretStore = {
    get: (key) => secrets.get(key) ?? null,
    set: (key, value) => {
      secrets.set(key, value)
    },
    forget: (key) => {
      secrets.delete(key)
    },
  }
  keys.forEach((key, index) => saveKey(store, key, `Fixture ${index}`, NOW + index))
  return store
}

const field = (description: string) => ({description, value: {type: type('string')}, required: true})
const schema = (properties: Record<string, unknown>) => ({type: type('struct'), properties})
const publicSchema = {
  ...schema({units: field('Display units')}),
  schema: CID.parse(cid({fixture: 'meta-schema'})),
}
const privateSchema = schema({apiKey: field('Weather provider key')})
const toolPublicSchema = schema({units: field('Shadowed tool units'), region: field('Tool region')})
const toolPrivateSchema = schema({toolToken: field('Tool token')})
const schemaRef = (value: unknown) => `ipfs://${cid(value)}`
const appMetadata = {
  type: type('app'),
  name: 'Weather',
  summary: 'Forecast reader',
  icon: 'ipfs://untouched-icon',
  appEnvironmentUrl: HOST,
  publicConfig: {units: 'metric'},
  publicConfigSchema: schemaRef(publicSchema),
  privateConfigSchema: schemaRef(privateSchema),
}
const toolMetadata = {
  type: type('tool'),
  name: 'Lookup',
  publicConfigSchema: schemaRef(toolPublicSchema),
  privateConfigSchema: schemaRef(toolPrivateSchema),
}
const card = {
  block: {id: 'lookup01', type: 'Embed', link: toolId, text: '', annotations: [], attributes: {view: 'Card'}},
  children: [],
}

function resource(docPath: string, metadata: Record<string, unknown>, content = [card], docVersion = version) {
  const id = `hm://${owner.accountId}${docPath}`
  return {
    type: 'document',
    id: {id, uid: owner.accountId, path: docPath.slice(1).split('/'), version: docVersion},
    document: {
      account: owner.accountId,
      path: docPath,
      version: docVersion,
      genesis: docPath === path ? genesis : cid({fixture: 'tool genesis'}),
      generationInfo,
      visibility: 'PUBLIC',
      metadata,
      content,
      authors: [owner.accountId],
      createTime: '2023-11-14T22:13:19.000Z',
      updateTime: '2023-11-14T22:13:20.000Z',
    },
  }
}

// GetCID returns the daemon's DAG-JSON under `value`, not decoded CBOR objects or SuperJSON types.
function dagJson(value: unknown): unknown {
  if (value instanceof CID) return {'/': value.toString()}
  if (value instanceof Uint8Array) return {'/': {bytes: base64.encode(value).replace(/=+$/, '')}}
  if (Array.isArray(value)) return value.map(dagJson)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, dagJson(v)]))
  }
  return value
}

function grant({issuer = owner, delegate = writer, scope = '/apps', role = 'WRITER'} = {}) {
  const unsigned = {
    type: 'Capability',
    signer: principal(issuer),
    delegate: principal(delegate),
    path: scope,
    role,
    label: 'App editor',
    ts: NOW - 1000,
    sig: new Uint8Array(64),
  }
  const blob = {...unsigned, sig: sign(issuer.privateKey, encode(unsigned))}
  return {
    blob,
    row: {
      id: cid(blob),
      issuer: issuer.accountId,
      account: owner.accountId,
      delegate: delegate.accountId,
      path: scope,
      role,
      isExact: false,
      label: unsigned.label,
      createTime: new Date(unsigned.ts).toISOString(),
    },
  }
}

type InputBlob = {cid?: string; data: Uint8Array}
type RequestLog = {url: URL; method: string; headers: Headers; body: Uint8Array}
type PublishedChange = {
  type: 'Change'
  genesis: CID
  deps: CID[]
  depth: number
  signer: Uint8Array
  ts: number
  body: {opCount: number; ops: {type: string; attrs?: {key: string[]; value: unknown}[]}[]}
}
type PublishedRef = {
  type: 'Ref'
  heads: CID[]
  genesisBlob: CID
  generation: number
  path: string
  signer: Uint8Array
  space?: Uint8Array
  capability?: CID
  ts: number
}
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const runInfo = {
  appId,
  spaceUid: owner.accountId,
  startedBy: owner.accountId,
  privateConfigKeys: ['apiKey'],
  createdAt: NOW - 1000,
  updatedAt: NOW - 1000,
}
function hostResponse(value: unknown) {
  return new Response(new Uint8Array(encode(value)), {headers: {'Content-Type': 'application/cbor'}})
}

function mockServer() {
  const requests: RequestLog[] = []
  const unexpected: string[] = []
  const schemaBlobs = new Map<string, unknown>(
    [publicSchema, privateSchema, toolPublicSchema, toolPrivateSchema].map((value) => [cid(value), value]),
  )
  const tool = resource(`${path}/lookup`, toolMetadata, [])
  let published: ReturnType<typeof resource> | undefined
  const server = {
    app: resource(path, appMetadata) as unknown,
    history: history as unknown,
    caps: [] as ReturnType<typeof grant>['row'][],
    host: () => hostResponse({_: 'AppRunResponse', run: runInfo}),
    refuse: false,
    acknowledge: true,
    redirectApp: false,
    reflect: true,
    requests,
    unexpected,
    schemaBlobs,
    publications: [] as InputBlob[][],
    showPublished() {
      server.app = published
    },
  }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url)
    const body = request.method === 'POST' ? new Uint8Array(await request.arrayBuffer()) : new Uint8Array()
    requests.push({url, method: request.method, headers: request.headers, body})
    const read = (json: unknown) => Response.json({json})
    if (url.origin === HOST && url.pathname === '/api/message' && request.method === 'POST') return server.host()
    if (url.origin === SERVER) {
      if (request.method === 'GET') {
        switch (url.pathname) {
          case '/api/Resource': {
            const id = url.searchParams.get('id')?.split(/[?#]/)[0]
            if (id === appId) {
              const response = read(server.app)
              if (server.redirectApp) {
                if (request.redirect === 'error') throw new TypeError('redirect refused')
                if (request.redirect === 'manual') return Response.redirect(`${SERVER}/redirected`, 302)
                // Fetch in follow mode exposes the destination body and marks the response redirected.
                Object.defineProperty(response, 'redirected', {value: true})
              }
              return response
            }
            if (id === toolId) return read(tool)
            break
          }
          case '/api/ListCapabilities':
            return read({capabilities: server.caps})
          case '/api/ListChanges':
            return read(server.history)
          case '/api/GetCID': {
            const value = schemaBlobs.get(url.searchParams.get('cid') ?? '')
            if (value !== undefined) return read({value: dagJson(value)})
            return new Response(null, {status: 404})
          }
        }
      }
      if (url.pathname === '/api/PublishBlobs' && request.method === 'POST') {
        const {blobs} = decode<{blobs: InputBlob[]}>(body)
        server.publications.push(blobs)
        if (server.refuse) return new Response('refused', {status: 403})
        const metadata = {...appMetadata}
        const cids = blobs.map(({data}) => cidFromBytes(data).toString())
        for (const [{data}, blobCid] of blobs.map((blob, i) => [blob, cids[i]!] as const)) {
          const item = decode<PublishedChange | PublishedRef | Record<string, unknown>>(data)
          if (item.type === 'Change') {
            for (const op of (item as PublishedChange).body.ops) {
              for (const attr of op.attrs ?? []) Object.assign(metadata, {[attr.key.join('.')]: attr.value})
            }
            published = resource(path, metadata, [card], blobCid)
          } else if (item.type !== 'Ref') {
            schemaBlobs.set(blobCid, item)
          }
        }
        if (server.reflect) server.showPublished()
        return read({cids: server.acknowledge ? cids : []})
      }
    }
    unexpected.push(`${request.method} ${url}`)
    throw new Error(`Unexpected mocked request: ${request.method} ${url}`)
  }) as typeof fetch
  return server
}

function publication(server: ReturnType<typeof mockServer>) {
  expect(server.unexpected).toEqual([])
  expect(server.publications).toHaveLength(1)
  const posts = server.requests.filter(({url}) => url.pathname === '/api/PublishBlobs')
  expect(posts).toHaveLength(1)
  expect(posts[0]!.headers.get('content-type')).toBe('application/cbor')
  const blobs = server.publications[0]!.map((blob) => ({
    ...blob,
    hash: cidFromBytes(blob.data).toString(),
    value: decode<Record<string, unknown>>(blob.data),
  }))
  const changes = blobs.filter(({value}) => value.type === 'Change')
  const refs = blobs.filter(({value}) => value.type === 'Ref')
  expect(changes).toHaveLength(1)
  expect(refs).toHaveLength(1)
  expect(verifyBlob(changes[0]!.data)).toBe(true)
  expect(verifyBlob(refs[0]!.data)).toBe(true)
  const attrs = (changes[0]!.value as PublishedChange).body.ops.flatMap((op) => {
    expect(op.type).toBe('SetAttributes')
    expect(op.attrs).toBeDefined()
    return op.attrs!
  })
  return {
    blobs,
    attrs,
    change: changes[0]!.value as PublishedChange,
    changeCid: changes[0]!.hash,
    ref: refs[0]!.value as PublishedRef,
  }
}

const rename = (draft: AppSettingsDraft, name = 'Weather Plus'): AppSettingsDraft => ({
  name,
  summary: draft.summary,
  rows: draft.rows,
})
const appReads = (server: ReturnType<typeof mockServer>) =>
  server.requests.filter(
    ({url}) => url.pathname === '/api/Resource' && url.searchParams.get('id')?.split(/[?#]/)[0] === appId,
  )

async function refusesSave(server: ReturnType<typeof mockServer>, args: Parameters<typeof saveAppSettings>) {
  await expect(saveAppSettings(...args)).rejects.toBeInstanceOf(Error)
  expect(server.requests.filter(({url}) => url.pathname === '/api/PublishBlobs')).toEqual([])
  expect(server.unexpected).toEqual([])
}

describe('app settings publication', () => {
  test('submits both schema blobs with exactly one signed Change and Ref, then reads back the result', async () => {
    const server = mockServer()
    const cap = grant()
    server.caps.push(cap.row)
    server.schemaBlobs.set(cap.row.id, cap.blob)
    const store = localStore(owner, writer)
    const current = target(writer.accountId)
    const page = await loadAppSettings(store, current, NOW)
    expect(page.canEdit).toBe(true)
    expect(page.base).toMatchObject({...current, genesis, generation: '42'})
    expect(server.publications).toHaveLength(0)
    const draft: AppSettingsDraft = {
      ...rename(page),
      rows: {
        public: page.rows.public.map((row) => ({...row, description: 'Temperature units'})),
        private: page.rows.private.map((row) => ({...row, description: 'Provider credential'})),
      },
    }
    const startOfSave = server.requests.length
    const receipt = await saveAppSettings(store, current, page.base, draft, NOW)
    const {attrs, blobs, change, changeCid, ref} = publication(server)
    expect(blobs).toHaveLength(5)
    const proof = blobs.find(({hash}) => hash === cap.row.id)
    expect(proof?.cid).toBe(cap.row.id)
    expect(proof && verifyBlob(proof.data)).toBe(true)
    expect(attrs.map(({key}) => key)).toEqual(
      expect.arrayContaining([['name'], ['publicConfigSchema'], ['privateConfigSchema']]),
    )
    expect(attrs).toHaveLength(3)
    expect(attrs.find(({key}) => key[0] === 'name')?.value).toBe(draft.name)
    for (const [key, updated] of [
      ['publicConfigSchema', {...publicSchema, properties: {units: field('Temperature units')}}],
      ['privateConfigSchema', schema({apiKey: field('Provider credential')})],
    ] as const) {
      const blob = blobs.find(({hash}) => hash === cid(updated))
      expect(blob).toBeDefined()
      expect(blob?.cid).toBe(blob?.hash)
      expect(attrs.find((attr) => attr.key[0] === key)).toEqual({key: [key], value: schemaRef(updated)})
    }
    expect(change.genesis.toString()).toBe(genesis)
    expect(change.deps.map(String).sort()).toEqual(heads)
    expect(change.depth).toBe(3)
    expect(change.signer).toEqual(principal(writer))
    expect(change.ts).toBe(NOW)
    expect(ref).toMatchObject({path, generation: 42, signer: principal(writer), space: principal(owner), ts: NOW})
    expect(ref.genesisBlob.toString()).toBe(genesis)
    expect(ref.heads.map(String)).toEqual([changeCid])
    expect(String(ref.capability)).toBe(cap.row.id)
    const saveRequests = server.requests.slice(startOfSave)
    const postIndex = saveRequests.findIndex(({url}) => url.pathname === '/api/PublishBlobs')
    const historyRead = saveRequests.slice(0, postIndex).find(({url}) => url.pathname === '/api/ListChanges')
    expect(historyRead?.url.searchParams.get('targetId')?.split(/[?#]/)[0]).toBe(appId)
    expect(appReads(server).some((read) => saveRequests.slice(postIndex + 1).includes(read))).toBe(true)
    expect(receipt).toMatchObject({ok: true, version: changeCid, page: {base: {version: changeCid}, ...draft}})
  })

  test('an acknowledged but still stale read returns a receipt without a page; refreshing never republishes', async () => {
    const server = mockServer()
    server.reflect = false
    const store = localStore(owner)
    const current = target()
    const page = await loadAppSettings(store, current, NOW)
    const draft = {...rename(page, page.name), summary: ''}
    const receipt = await saveAppSettings(store, current, page.base, draft, NOW)
    const {attrs, blobs, changeCid, ref} = publication(server)
    expect(blobs).toHaveLength(2)
    expect(attrs).toEqual([{key: ['summary'], value: ''}])
    expect(ref.signer).toEqual(principal(owner))
    expect(ref.capability).toBeUndefined()
    expect(receipt).toEqual({ok: true, version: changeCid, page: null})
    const posts = server.requests.findIndex(({url}) => url.pathname === '/api/PublishBlobs')
    expect(appReads(server).some((read) => server.requests.indexOf(read) > posts)).toBe(true)
    server.showPublished()
    const refreshed = await loadAppSettings(store, {...current, version: receipt.version}, NOW)
    expect(refreshed.summary).toBe('')
    expect(refreshed.base.version).toBe(changeCid)
    expect(server.publications).toHaveLength(1)
    expect(server.unexpected).toEqual([])
  })

  for (const failure of ['refused', 'unacknowledged'] as const) {
    test(`${failure} POST rejects and never runs the confirmation read`, async () => {
      const server = mockServer()
      server.refuse = failure === 'refused'
      server.acknowledge = false
      const store = localStore(owner)
      const current = target()
      const page = await loadAppSettings(store, current, NOW)
      await expect(saveAppSettings(store, current, page.base, rename(page), NOW)).rejects.toBeInstanceOf(Error)
      expect(server.publications).toHaveLength(1)
      const post = server.requests.findIndex(({url}) => url.pathname === '/api/PublishBlobs')
      expect(appReads(server).every((read) => server.requests.indexOf(read) < post)).toBe(true)
      expect(server.unexpected).toEqual([])
    })
  }
})

describe('app settings save preflight', () => {
  for (const [name, changeTarget] of [
    ['a pinned route', {pinned: true}],
    ['an unversioned route', {version: ''}],
    ['a changed route version', {version: heads[0]}],
    ['another app path', {appId: `${appId}-other`}],
    ['another server', {server: 'https://another.example.test'}],
    ['a switched signing identity', {account: writer.accountId}],
  ] as const) {
    test(`refuses ${name}`, async () => {
      const server = mockServer()
      const store = localStore(owner, writer)
      const current = target()
      const page = await loadAppSettings(store, current, NOW)
      await refusesSave(server, [store, {...current, ...changeTarget}, page.base, rename(page), NOW])
    })
  }

  const serverChanges: [string, (server: ReturnType<typeof mockServer>) => void][] = [
    [
      'a newer document than the draft',
      (server) => {
        server.app = resource(path, appMetadata, [card], heads[0]!)
      },
    ],
    [
      'history with a new latestVersion',
      (server) => {
        server.history = {...history, latestVersion: heads[0]}
      },
    ],
    [
      'a different returned path',
      (server) => {
        server.app = resource(`${path}-other`, appMetadata)
      },
    ],
    [
      'a different returned owner',
      (server) => {
        const app = resource(path, appMetadata)
        server.app = {...app, document: {...app.document, account: stranger.accountId}}
      },
    ],
    [
      'an HM redirect to another app',
      (server) => {
        const app = resource(path, appMetadata)
        server.app = {type: 'redirect', id: app.id, redirectTarget: resource(`${path}-other`, appMetadata).id}
      },
    ],
    [
      'an HTTP redirect even if the destination returns matching document metadata',
      (server) => {
        server.redirectApp = true
      },
    ],
    [
      'an HM redirect back to the same app',
      (server) => {
        const app = resource(path, appMetadata)
        server.app = {type: 'redirect', id: app.id, redirectTarget: app.id}
      },
    ],
  ]
  for (const [name, alter] of serverChanges) {
    test(`refuses ${name} before publishing`, async () => {
      const server = mockServer()
      const store = localStore(owner)
      const current = target()
      const page = await loadAppSettings(store, current, NOW)
      alter(server)
      await refusesSave(server, [store, current, page.base, rename(page), NOW])
    })
  }

  test('rechecks that the selected key still exists, with no fallback to the owner key', async () => {
    const server = mockServer()
    const cap = grant()
    server.caps.push(cap.row)
    server.schemaBlobs.set(cap.row.id, cap.blob)
    const store = localStore(owner, writer)
    const current = target(writer.accountId)
    const page = await loadAppSettings(store, current, NOW)
    expect(page.canEdit).toBe(true)
    expect(removeKey(store, writer.accountId)).toBe(true)
    await refusesSave(server, [store, current, page.base, rename(page), NOW])
  })

  const invalidGrants = [
    ['different delegate', grant({delegate: stranger})],
    ['different issuer', grant({issuer: stranger})],
    ['unsupported role', grant({role: 'ROLE_UNSPECIFIED'})],
    ['sibling path with the same prefix', grant({scope: '/apps/weath'})],
    ['mismatched CID', grant()],
  ] as const
  for (const [name, cap] of invalidGrants) {
    test(`an advertised capability cannot authorize a save: ${name}`, async () => {
      const server = mockServer()
      const good = grant()
      server.caps.push(good.row)
      server.schemaBlobs.set(good.row.id, good.blob)
      const store = localStore(owner, writer, stranger)
      const current = target(writer.accountId)
      const page = await loadAppSettings(store, current, NOW)
      expect(page.canEdit).toBe(true)
      // A successful access check on open is not authority to save later.
      server.caps.splice(0, 1, cap.row)
      let blob = cap.blob
      if (name === 'mismatched CID') {
        const unsigned = {...cap.blob, ts: cap.blob.ts - 1, sig: new Uint8Array(64)}
        blob = {...unsigned, sig: sign(owner.privateKey, encode(unsigned))}
        expect(verifyBlob(encode(blob))).toBe(true)
        expect(cid(blob)).not.toBe(cap.row.id)
      }
      server.schemaBlobs.set(cap.row.id, blob)
      await refusesSave(server, [store, current, page.base, rename(page), NOW])
    })
  }

  test('refuses an unchanged draft instead of advancing the app history', async () => {
    const server = mockServer()
    const store = localStore(owner)
    const current = target()
    const {name, summary, rows, base} = await loadAppSettings(store, current, NOW)
    await refusesSave(server, [store, current, base, {name, summary, rows}, NOW])
  })
})

describe('published requirements and read-only host status', () => {
  test('combines app and tool requirements, but only app fields are editable; signs only GetAppRun', async () => {
    const server = mockServer()
    const current = target(writer.accountId)
    const page = await loadAppSettings(localStore(owner, writer), current, NOW)
    expect(page.rows.public.map(({name}) => name)).toEqual(['units'])
    expect(page.rows.private.map(({name}) => name)).toEqual(['apiKey'])
    expect(page.requirements.rows.public.map(({name, description}) => [name, description])).toEqual([
      ['units', 'Display units'],
      ['region', 'Tool region'],
    ])
    expect(page.requirements.rows.private.map(({name}) => name)).toEqual(['apiKey', 'toolToken'])
    expect(page.requirements).toMatchObject({
      complete: true,
      host: 'running',
      missing: {public: ['region'], private: ['toolToken']},
    })
    const writes = server.requests.filter(({method}) => method === 'POST')
    expect(writes.map(({url}) => url.href)).toEqual([`${HOST}/api/message`])
    const signed = writes[0]!
    expect(signed.headers.get('content-type')).toBe('application/cbor')
    expect(verifyBlob(signed.body)).toBe(true)
    expect(decode(signed.body)).toMatchObject({
      type: 'AgentsAction',
      protocol: 3,
      signer: principal(writer),
      account: principal(writer),
    })
    expect(decode<{action: unknown}>(signed.body).action).toEqual({_: 'GetAppRun', appId, ts: NOW})
    expect(server.unexpected).toEqual([])
  })

  const statuses = [
    ['no run', () => hostResponse({_: 'AppRunResponse', run: null}), 'stopped', ['apiKey', 'toolToken']],
    ['host unavailable', () => new Response(null, {status: 503}), 'unknown', null],
    [
      'malformed names list',
      () => hostResponse({_: 'AppRunResponse', run: {...runInfo, privateConfigKeys: {apiKey: true}}}),
      'unknown',
      null,
    ],
    [
      'unexpected action reply',
      () => hostResponse({_: 'Error', message: 'Unsupported action: GetAppRun'}),
      'unknown',
      null,
    ],
  ] as const
  for (const [name, reply, host, missingPrivate] of statuses) {
    test(`${name} maps to ${host}, not an assumed list of configured keys`, async () => {
      const server = mockServer()
      server.host = reply
      const page = await loadAppSettings(localStore(owner), target(), NOW)
      expect(page.requirements.host).toBe(host)
      expect(page.requirements.missing).toEqual({
        public: ['region'],
        private: missingPrivate ? [...missingPrivate] : null,
      })
      expect(server.publications).toHaveLength(0)
      expect(server.unexpected).toEqual([])
    })
  }

  test('without the selected key, never ask the host as another account', async () => {
    const server = mockServer()
    const page = await loadAppSettings(localStore(owner), target(writer.accountId), NOW)
    expect(page.canEdit).toBe(false)
    expect(page.requirements).toMatchObject({host: 'unknown', missing: {private: null}})
    expect(server.requests.filter(({method}) => method === 'POST')).toEqual([])
    expect(server.unexpected).toEqual([])
  })
})

test('removing the last app declaration clears only its ref; the refreshed requirement comes from the tool', async () => {
  const server = mockServer()
  const store = localStore(owner)
  const current = target()
  const page = await loadAppSettings(store, current, NOW)
  expect(page.requirements.rows.public.find((row) => row.name === 'units')?.description).toBe('Display units')
  const receipt = await saveAppSettings(
    store,
    current,
    page.base,
    {
      name: page.name,
      summary: page.summary,
      rows: {...page.rows, public: []},
    },
    NOW,
  )
  const {attrs, blobs} = publication(server)
  expect(attrs).toEqual([{key: ['publicConfigSchema'], value: null}])
  expect(blobs).toHaveLength(2)
  expect(receipt.page?.rows.public).toEqual([])
  expect(receipt.page?.requirements.rows.public.find((row) => row.name === 'units')?.description).toBe(
    'Shadowed tool units',
  )
  expect(receipt.page?.requirements.missing).toEqual({public: ['region'], private: ['toolToken']})
})

test('a name-only edit does not rewrite an untouched legacy private schema or carry its defaults', async () => {
  const server = mockServer()
  const old = schema({apiKey: {...field('Old declaration'), default: 'fixture-default-not-a-secret'}})
  server.schemaBlobs.set(cid(old), old)
  server.app = resource(path, {...appMetadata, privateConfigSchema: schemaRef(old)})
  const store = localStore(owner)
  const current = target()
  const page = await loadAppSettings(store, current, NOW)
  const updated = rename(page)
  await saveAppSettings(store, current, page.base, updated, NOW)
  expect(JSON.stringify(page)).not.toContain('fixture-default-not-a-secret')
  expect(publication(server).attrs).toEqual([{key: ['name'], value: updated.name}])
  expect(server.publications[0]).toHaveLength(2)
})

test('an unnamed environment resolves through the space site; canonical apps route is /message', async () => {
  const server = mockServer()
  server.app = resource(path, {...appMetadata, appEnvironmentUrl: ''})
  const regular = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input))
    if (url.searchParams.get('id') === `hm://${owner.accountId}`) {
      calls.push('home')
      return Response.json({json: resource('', {siteUrl: 'https://space.example.test'}, [])})
    }
    if (url.href === 'https://space.example.test/hm/api/config') {
      calls.push('config')
      return Response.json({appEnvironmentUrl: `${HOST}/hm/api/apps`})
    }
    if (url.href === `${HOST}/hm/api/apps/message`) {
      calls.push('status')
      expect(init?.redirect).toBe('error')
      return hostResponse({_: 'AppRunResponse', run: runInfo})
    }
    return regular(input, init)
  }) as typeof fetch
  const page = await loadAppSettings(localStore(owner), target(), NOW)
  expect(page.requirements.host).toBe('running')
  expect(calls).toEqual(['home', 'config', 'status'])
})

test('an unchanged app version cannot authorize rewriting a moving schema document', async () => {
  const server = mockServer()
  const id = `hm://${owner.accountId}/declarations`
  server.app = resource(path, {...appMetadata, publicConfigSchema: id})
  const regular = globalThis.fetch
  let schemaDefinition = schemaRef(publicSchema)
  globalThis.fetch = (async (input, init) => {
    if (new URL(String(input)).searchParams.get('id') === id) {
      return Response.json({json: resource('/declarations', {schemaDefinition}, [])})
    }
    return regular(input, init)
  }) as typeof fetch
  const store = localStore(owner),
    current = target()
  const page = await loadAppSettings(store, current, NOW)
  schemaDefinition = schemaRef(toolPublicSchema)
  await refusesSave(server, [store, current, page.base, rename(page), NOW])
})
