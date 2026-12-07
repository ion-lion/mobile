import {afterEach, beforeAll, expect, test} from 'bun:test'
import {createProfilePublishBlobs, keyPairFromMnemonic, signerFromKeyPair, verifyBlob} from '../../crypto'
import {decode} from '../../crypto/cbor'
import {removeKey, saveKey, type SecretStore} from '../../identity'
import {domainLoad, domainRun, WEB_DOMAIN_HOSTING_ORIGIN as HOSTING, WEB_DOMAIN_SECRET} from '../web-domain'

const GATEWAY = 'https://gateway.example.test'
const FREE = 'https://mine.hyper.media'
const CUSTOM = 'https://www.example.test'
const EMAIL = 'owner@example.test'
const TOKEN = 'fixture-only-token'
const BINDING = 'fixture-only-binding'
const SETUP_SECRET = 'fixture-only-setup'
const NOW = 1_780_000_000_000
const pair = keyPairFromMnemonic(
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
)
const uid = pair.accountId
let genesis: string
let initialVersion: string
const realFetch = globalThis.fetch

beforeAll(async () => {
  const result = await createProfilePublishBlobs(
    {account: uid, metadata: {name: 'Home'}, timestampMs: NOW - 100},
    signerFromKeyPair(pair),
  )
  genesis = String(result.genesis)
  initialVersion = String(result.changeCid)
})
afterEach(() => {
  globalThis.fetch = realFetch
})

type Blob = {data: Uint8Array; cid?: string}
type Call = {origin: string; path: string; method: string; body: any; auth: string | null; params: URLSearchParams}
function fixture({address = '', owner = true}: {address?: string; owner?: boolean} = {}) {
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
  if (owner) saveKey(store, pair, 'Home', NOW)
  const document = {
    account: uid,
    path: '',
    genesis,
    version: initialVersion,
    generationInfo: {generation: '1'},
    updateTime: new Date(NOW - 100).toISOString(),
    visibility: 'PUBLIC',
    metadata: {siteUrl: address, name: 'Home'},
  }
  const service = {
    exists: !!address,
    registered: !!address,
    synced: true,
    hostingOwned: true,
    domainStatus: 'WaitingForDNS',
    domainExists: address === CUSTOM,
    versionVisible: true,
    allowWrite: true,
    failAfterWrite: false,
    renameResponseLost: false,
    createResponseLost: false,
    domainResponseLost: false,
    expired: false,
    hostedUrl: FREE,
    name: 'mine',
  }
  const history = [
    {id: genesis, deps: [] as string[]},
    {id: initialVersion, deps: [genesis]},
  ]
  const calls: Call[] = []
  const writes: Blob[][] = []
  const envelope = (json: unknown) => Response.json({json})
  const hostedSite = () => ({
    id: 'site',
    name: service.name,
    url: service.hostedUrl,
    activeConfig: service.registered ? {registeredAccountUid: uid} : null,
    services: [],
  })
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const {origin, pathname: path, searchParams: params} = new URL(url)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
    const auth = new Headers(init?.headers).get('authorization')
    calls.push({origin, path, method, body, auth, params})
    if (origin !== HOSTING) expect(auth).toBeNull()
    if (origin === GATEWAY) {
      if (path === '/api/Resource') return envelope({type: 'document', document})
      if (path === '/api/ListChanges') return envelope({latestVersion: document.version, changes: history})
      if (path === '/api/PublishBlobs') {
        expect(init?.redirect).toBe('error')
        const {blobs} = decode<{blobs: Blob[]}>(body)
        writes.push(blobs)
        if (service.allowWrite && service.versionVisible) {
          const change = decode<any>(blobs[0]!.data)
          document.metadata.siteUrl = change.body.ops[0].attrs[0].value
          document.version = blobs[0]!.cid!
          if (!history.some((c) => c.id === document.version))
            history.push({id: document.version, deps: change.deps.map(String)})
        }
        if (service.failAfterWrite) throw new Error(`lost response ${TOKEN}`)
        return new Response(null, {status: service.allowWrite ? 200 : 503})
      }
      if (path === '/hm/api/config')
        return Response.json({peerId: 'source', addrs: ['/dns/gateway.example.test/tcp/443/wss']})
      if (path === '/api/DiscoveryStatus') return envelope({state: 'found', version: params.get('v')})
    }
    if (origin === service.hostedUrl || origin === FREE) {
      if (path === '/hm/api/config')
        return Response.json({peerId: 'target', registeredAccountUid: service.registered ? uid : undefined})
      if (path === '/hm/api/register') {
        expect(body).toMatchObject({accountUid: uid, registrationSecret: SETUP_SECRET, peerId: 'source'})
        service.registered = true
        return Response.json({message: 'Success'})
      }
      if (path === '/api/DiscoveryStatus')
        return envelope(service.synced ? {state: 'found', version: params.get('v')} : {state: 'pending'})
    }
    if (origin === HOSTING) {
      if (path === '/api/info') return Response.json({hostDomain: 'hyper.media', pricing: {free: {siteCount: 1}}})
      if (path === '/api/auth/code/start')
        return Response.json({
          status: 'code-sent',
          email: body.email,
          binding: BINDING,
          expireTime: NOW + 9000,
          resendAllowedTime: NOW + 1000,
        })
      if (path === '/api/auth/code/verify') {
        expect(body).toEqual({email: EMAIL, binding: BINDING, code: '0123'})
        return Response.json({status: 'success', email: EMAIL, sessionToken: TOKEN})
      }
      expect(auth).toBe(`Bearer ${TOKEN}`)
      if (service.expired) return Response.json({message: 'do not expose'}, {status: 401})
      if (path === '/api/sites' && method === 'GET')
        return Response.json(service.exists && service.hostingOwned ? [hostedSite()] : [])
      if (path === '/api/sites' && method === 'POST') {
        service.exists = true
        if (service.createResponseLost) throw new Error(SETUP_SECRET)
        return Response.json({
          subdomain: body.subdomain,
          host: 'mine.hyper.media',
          registrationSecret: SETUP_SECRET,
          setupUrl: `${FREE}/hm/register?secret=${SETUP_SECRET}`,
        })
      }
      if (path === '/api/domains') {
        expect(body).toEqual({hostname: 'www.example.test', currentSiteUrl: service.hostedUrl})
        service.domainExists = true
        if (service.domainResponseLost) throw new Error(TOKEN)
        return Response.json({hostname: body.hostname, domainId: 'domain'})
      }
      if (path === '/api/domains/domain') return Response.json({status: service.domainStatus})
      if (path === '/api/sites/site/domains')
        return Response.json(service.domainExists ? [{hostname: 'www.example.test'}] : [])
      if (path === '/api/sites/site' && method === 'PATCH') {
        expect(body.currentName).toBe(service.name)
        service.name = body.name
        service.hostedUrl = `https://${body.name}.hyper.media`
        if (service.renameResponseLost) throw new Error(TOKEN)
        return Response.json(hostedSite())
      }
      if (path === '/api/sites/site/transfer') {
        expect(body.currentName).toBe(service.name)
        service.hostingOwned = false
        return Response.json({success: true, email: body.email})
      }
    }
    throw new Error(`Unexpected test request ${method} ${origin}${path}`)
  }) as typeof fetch
  const route = [GATEWAY, uid, uid] as const
  const run = (action: string, input = '', time = NOW) => domainRun([...route, action, input, time], store)
  const load = () => domainLoad(route, store)
  const login = async () => {
    expect(await run('email', EMAIL)).toMatchObject({step: 'verify', email: EMAIL, error: ''})
    return run('verify', '0123')
  }
  const count = (path: string, method?: string) =>
    calls.filter((c) => c.path === path && (!method || c.method === method)).length
  return {calls, data, document, load, login, run, service, count, writes, store}
}

function signedSiteChange(blobs: Blob[], expected: string) {
  expect(blobs).toHaveLength(2)
  expect(blobs.every((blob) => verifyBlob(blob.data))).toBe(true)
  const change = decode<any>(blobs[0]!.data)
  const ref = decode<any>(blobs[1]!.data)
  expect(change.body.ops).toEqual([{type: 'SetAttributes', attrs: [{key: ['siteUrl'], value: expected}]}])
  expect(String(change.genesis)).toBe(genesis)
  expect(ref.heads.map(String)).toEqual([blobs[0]!.cid])
  expect(ref.generation).toBe(1)
  return change
}

test('uses Resource for the address and gates every mutation on the space owner key', async () => {
  const f = fixture({address: FREE, owner: false})
  expect(await f.load()).toMatchObject({address: FREE, canEdit: false, canManage: false, step: 'view', error: ''})
  for (const action of [
    'free',
    'custom',
    'email',
    'verify',
    'resend',
    'subdomain',
    'hostname',
    'status',
    'rename',
    'transfer',
    'remove',
    'retry',
  ]) {
    expect(await f.run(action, 'some-input')).toMatchObject({
      address: FREE,
      canEdit: false,
      error: 'The space owner key is required on this device.',
    })
  }
  expect(f.calls.every((c) => c.origin === GATEWAY && c.path === '/api/Resource')).toBe(true)
  expect(f.data.has(WEB_DOMAIN_SECRET)).toBe(false)
})

test('a different active identity cannot use a stored owner key or see its hosting session', async () => {
  const f = fixture({address: FREE})
  await f.login()
  const route = [GATEWAY, uid, 'otherIdentity'] as const
  expect(await domainLoad(route, f.store)).toMatchObject({address: FREE, canEdit: false, email: '', canManage: false})
  expect(await domainRun([...route, 'remove', '', NOW], f.store)).toMatchObject({canEdit: false, address: FREE})
  expect(f.writes).toHaveLength(0)
})

test('login persists the binding and token only in Exact secret storage', async () => {
  const f = fixture()
  expect(await f.run('free')).toMatchObject({step: 'email', canFree: true, hostDomain: 'hyper.media'})
  const email = await f.run('email', EMAIL)
  expect(await f.load()).toMatchObject({step: 'verify', email: EMAIL})
  expect((await f.run('resend')).error).toContain('Wait')
  expect((await f.run('verify', '123')).error).toContain('four-digit')
  expect((await f.run('verify', '0123', NOW + 9001)).error).toContain('expired')
  expect(await f.run('resend', '', NOW + 1001)).toMatchObject({step: 'verify', error: ''})
  const verified = await f.run('verify', '0123', NOW + 1002)
  expect(verified).toMatchObject({step: 'subdomain', email: EMAIL, error: ''})
  for (const secret of [BINDING, TOKEN, '0123']) expect(JSON.stringify([email, verified])).not.toContain(secret)
  expect(f.data.get(WEB_DOMAIN_SECRET)).toContain(TOKEN)
  expect(f.data.get(WEB_DOMAIN_SECRET)).not.toContain(BINDING)
  const other = await domainLoad([GATEWAY, uid, uid], {get: f.store.get, set: f.store.set, forget: f.store.forget})
  expect(other.step).toBe('subdomain')
})

test('custom setup survives a registration sync delay, publishes free first, and signs only after DNS is active', async () => {
  const f = fixture()
  f.service.synced = false
  expect((await f.run('custom')).step).toBe('email')
  expect((await f.login()).step).toBe('subdomain')
  const pending = await f.run('subdomain', 'Mine')
  expect(pending).toMatchObject({address: '', step: 'pending', status: 'registering', pendingHost: 'mine.hyper.media'})
  expect(pending.error).toContain('not confirmed yet')
  expect(JSON.stringify(pending)).not.toContain(SETUP_SECRET)
  expect(f.data.get(WEB_DOMAIN_SECRET)).toContain(SETUP_SECRET)
  expect(f.writes).toHaveLength(0)
  expect(await f.load()).toMatchObject({step: 'pending', status: 'registering'})
  f.service.synced = true
  expect(await f.run('retry')).toMatchObject({address: FREE, step: 'hostname', canManage: true, error: ''})
  expect(f.count('/api/sites', 'POST')).toBe(1)
  expect(f.count('/hm/api/register', 'POST')).toBe(1)
  expect(f.data.get(WEB_DOMAIN_SECRET)).not.toContain(SETUP_SECRET)
  expect(signedSiteChange(f.writes[0]!, FREE).deps.map(String)).toEqual([initialVersion])

  expect(await f.run('hostname', 'www.example.test')).toMatchObject({
    address: FREE,
    step: 'pending',
    status: 'waiting-dns',
    dnsTarget: 'mine.hyper.media',
    pendingHost: 'www.example.test',
  })
  expect(await f.run('status')).toMatchObject({address: FREE, status: 'waiting-dns'})
  f.service.domainStatus = 'Initializing'
  expect(await f.run('status')).toMatchObject({status: 'initializing', error: ''})
  expect(await f.load()).toMatchObject({address: FREE, step: 'pending', status: 'initializing'})
  f.service.domainStatus = 'Error'
  expect(await f.run('status')).toMatchObject({address: FREE, status: 'error'})
  expect(f.writes).toHaveLength(1)
  f.service.domainStatus = 'Active'
  expect(await f.run('retry')).toMatchObject({address: CUSTOM, step: 'manage', status: 'active', error: ''})
  expect(signedSiteChange(f.writes[1]!, CUSTOM).deps.map(String)).toEqual([f.writes[0]![0]!.cid])
  expect(f.count('/api/domains', 'POST')).toBe(1)
})

test('retries an unconfirmed signed write with the same change and confirms even if the HTTP reply is lost', async () => {
  const f = fixture({address: FREE})
  f.service.versionVisible = false
  const sent = await f.run('remove')
  expect(sent).toMatchObject({address: FREE, step: 'pending', status: 'publishing'})
  expect(sent.error).toContain('not been confirmed')
  expect(await f.load()).toMatchObject({address: FREE, status: 'publishing'})
  expect(f.writes).toHaveLength(1)
  f.service.versionVisible = true
  f.service.failAfterWrite = true
  expect(await f.run('retry', '', NOW + 200)).toMatchObject({address: '', step: 'view', status: '', error: ''})
  expect(f.writes[0]).toEqual(f.writes[1]!)
  signedSiteChange(f.writes[1]!, '')
})

test('a newer published address or a removed owner key prevents pending DNS from signing', async () => {
  const f = fixture({address: FREE})
  await f.login()
  await f.run('hostname', 'www.example.test')
  f.document.metadata.siteUrl = 'https://someone-else.example.test'
  f.service.domainStatus = 'Active'
  expect(await f.run('retry')).toMatchObject({
    address: f.document.metadata.siteUrl,
    step: 'pending',
    error: 'The space publication changed elsewhere. Review the current address before making another change.',
  })
  removeKey(f.store, uid)
  expect(await f.run('retry')).toMatchObject({canEdit: false, pendingHost: ''})
  expect(f.writes).toHaveLength(0)
})

test('renames reconcile a lost response without replaying PATCH and preserve custom metadata on subsequent rename and transfer', async () => {
  const f = fixture({address: FREE})
  expect(await f.login()).toMatchObject({step: 'manage', canManage: true})
  f.service.renameResponseLost = true
  expect(await f.run('rename', 'first')).toMatchObject({address: FREE, step: 'pending'})
  expect(await f.run('retry')).toMatchObject({address: 'https://first.hyper.media', step: 'manage', error: ''})
  expect(f.count('/api/sites/site', 'PATCH')).toBe(1)
  signedSiteChange(f.writes[0]!, 'https://first.hyper.media')
  f.document.metadata.siteUrl = CUSTOM
  f.service.domainExists = true
  f.service.renameResponseLost = false
  expect(await f.run('rename', 'second')).toMatchObject({address: CUSTOM, canManage: true, error: ''})
  expect(await f.run('transfer', 'recipient@example.test')).toMatchObject({
    address: CUSTOM,
    canManage: false,
    status: 'transferred',
    error: '',
  })
  expect(f.writes).toHaveLength(1)
  expect(f.count('/api/sites/site/transfer', 'POST')).toBe(1)
})

test('an unacknowledged create is never blindly replayed and survives concurrent submissions', async () => {
  const f = fixture({address: FREE})
  await f.login()
  f.service.domainResponseLost = true
  const results = await Promise.all([f.run('hostname', 'www.example.test'), f.run('hostname', 'www.example.test')])
  expect(results[0]).toMatchObject({step: 'pending', address: FREE})
  expect(results[1]!.error).toContain('pending web address')
  expect((await f.run('retry')).error).toContain('Domain creation could not be confirmed')
  expect(f.count('/api/domains', 'POST')).toBe(1)
  expect(f.writes).toHaveLength(0)
})

test('session expiry retains DNS progress and re-verification resumes against the same hosting account', async () => {
  const f = fixture({address: FREE})
  await f.login()
  await f.run('hostname', 'www.example.test')
  f.service.expired = true
  expect(await f.run('status')).toMatchObject({step: 'email', pendingHost: 'www.example.test'})
  expect((await f.run('email', 'other@example.test')).error).toContain('email that started')
  expect(f.data.get(WEB_DOMAIN_SECRET)).not.toContain(TOKEN)
  f.service.expired = false
  expect(await f.login()).toMatchObject({step: 'pending', status: 'waiting-dns', pendingHost: 'www.example.test'})
})
