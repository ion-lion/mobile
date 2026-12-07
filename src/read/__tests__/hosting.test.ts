import {expect, test} from 'bun:test'
import {hostingClient, HostingError} from '../hosting'

const challenge = {
  status: 'code-sent',
  email: 'demo@example.test',
  binding: 'challenge',
  expireTime: 100,
  resendAllowedTime: 50,
}

function fixture(...responses: Response[]) {
  const requests: Request[] = []
  const options: RequestInit[] = []
  const fetchStub: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      options.push(init ?? {})
      requests.push(new Request(input, init))
      const response = responses.shift()
      if (!response) throw new Error('Unexpected request')
      return response
    },
    {preconnect: () => {}},
  )
  return {requests, options, host: hostingClient('https://hosting.example.test', fetchStub)}
}

test('email authentication carries the server binding and preserves a leading zero', async () => {
  const {host, requests} = fixture(
    Response.json(challenge),
    Response.json({status: 'success', email: challenge.email, sessionToken: 'fixture-token', userId: 'not needed'}),
  )
  const pending = await host.startCode(` ${challenge.email} `)
  expect(await host.verifyCode(pending, '0123')).toEqual({
    status: 'success',
    email: challenge.email,
    sessionToken: 'fixture-token',
  })
  expect(requests.map((r) => new URL(r.url).pathname)).toEqual(['/api/auth/code/start', '/api/auth/code/verify'])
  expect(await requests[0].json()).toEqual({email: challenge.email})
  expect(await requests[1].json()).toEqual({email: challenge.email, binding: 'challenge', code: '0123'})
  expect(requests[1].redirect).toBe('error')
  expect(requests[1].headers.has('Authorization')).toBe(false)
})

test('wrong or expired codes remain recoverable without exposing a service error body', async () => {
  const {host, requests} = fixture(Response.json({status: 'error', message: 'private fixture value'}))
  expect(() => host.verifyCode({...challenge, status: 'code-sent'}, '12')).toThrow('four-digit')
  expect(requests).toHaveLength(0)
  await expect(host.verifyCode({...challenge, status: 'code-sent'}, '1234')).rejects.toThrow('wrong or has expired')
})

test('status preserves service stages and treats hosting authorization as separate', async () => {
  const phases = ['WaitingForDNS', 'Initializing', 'Active', 'Error']
  const {host, requests} = fixture(...phases.map((status) => Response.json({status})), new Response(null, {status: 401}))
  for (const phase of phases) expect(await host.domainStatus('fixture-token', 'domain/id')).toEqual({status: phase})
  expect(requests[0].url).toBe('https://hosting.example.test/api/domains/domain%2Fid')
  expect(requests[0].headers.get('Authorization')).toBe('Bearer fixture-token')
  await expect(host.domainStatus('fixture-token', 'domain-id')).rejects.toMatchObject({status: 401})
  expect(() => host.domainStatus('fixture-token', '..')).toThrow('Invalid')
})

test('unknown status is not treated as publication and an outage stays an error', async () => {
  const {host} = fixture(Response.json({status: 'unknown'}), new Response(null, {status: 503}))
  await expect(host.domainStatus('fixture-token', 'domain-id')).rejects.toBeInstanceOf(HostingError)
  await expect(host.info()).rejects.toMatchObject({status: 503})
  expect(() => hostingClient('https://hosting.example.test/space')).toThrow('Invalid')
})

const hosted = {
  id: 'site/id',
  name: 'old',
  url: 'https://old.example.test',
  activeConfig: {registeredAccountUid: 'space-account'},
  services: [{serviceEnd: null, plan: {dedicatedServerType: null}}],
}

test('site and domain operations use the desktop methods, bearer, and current-name preconditions', async () => {
  const created = {
    subdomain: hosted.name,
    host: hosted.url,
    setupUrl: `${hosted.url}/hm/register?secret=setup`,
    registrationSecret: 'setup',
  }
  const added = {hostname: 'example.test', domainId: 'domain-id'}
  const renamed = {id: hosted.id, name: 'new', url: 'https://new.example.test'}
  const transferred = {success: true, email: 'recipient@example.test'}
  const {host, requests, options} = fixture(
    Response.json([hosted]), Response.json(created), Response.json(added),
    Response.json([{...added, status: 'Active'}]), Response.json(renamed), Response.json(transferred),
  )
  const token = 'fixture-token'
  expect(await host.sites(token)).toEqual([{...hosted, customDomains: []}])
  expect(await host.createSite(token, hosted.name)).toEqual(created)
  expect(await host.createDomain(token, added.hostname, hosted.url)).toEqual(added)
  expect(await host.siteDomains(token, hosted.id)).toEqual([{hostname: added.hostname}])
  expect(await host.renameSite(token, hosted.id, renamed.name, hosted.name)).toEqual(renamed)
  expect(await host.transferSite(token, hosted.id, transferred.email, renamed.name)).toEqual(transferred)
  expect(requests.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
    ['GET', '/api/sites'], ['POST', '/api/sites'], ['POST', '/api/domains'],
    ['GET', '/api/sites/site%2Fid/domains'], ['PATCH', '/api/sites/site%2Fid'],
    ['POST', '/api/sites/site%2Fid/transfer'],
  ])
  expect(options.every((init) => init.credentials === 'omit')).toBe(true)
  for (const r of requests) {
    expect(new URL(r.url).origin).toBe('https://hosting.example.test')
    expect(r.headers.get('Authorization')).toBe(`Bearer ${token}`)
    expect(r.redirect).toBe('error')
  }
  expect(await requests[1].json()).toEqual({subdomain: hosted.name})
  expect(await requests[2].json()).toEqual({hostname: added.hostname, currentSiteUrl: hosted.url})
  expect(await requests[4].json()).toEqual({name: renamed.name, currentName: hosted.name})
  expect(await requests[5].json()).toEqual({email: transferred.email, currentName: renamed.name})
})

test('invalid IDs, missing session, conflicting moves and malformed successful responses fail closed', async () => {
  const {host, requests} = fixture(
    Response.json({message: 'private body'}, {status: 409}),
    Response.json({success: false}),
    Response.json([{...hosted, activeConfig: {registeredAccountUid: 100}}]),
  )
  expect(() => host.siteDomains('token', '..')).toThrow('Invalid hosting site ID')
  expect(() => host.renameSite('token', '.', 'new', 'old')).toThrow('Invalid hosting site ID')
  expect(() => host.transferSite('token', '', 'email', 'old')).toThrow('Invalid hosting site ID')
  await expect(host.sites('')).rejects.toMatchObject({status: 401})
  expect(requests).toHaveLength(0)
  await expect(host.renameSite('token', 'id', 'new', 'old')).rejects.toMatchObject({
    status: 409, message: 'Seed Hosting could not complete the request.',
  })
  await expect(host.transferSite('token', 'id', 'email', 'old')).rejects.toBeInstanceOf(HostingError)
  await expect(host.sites('token')).rejects.toBeInstanceOf(HostingError)
})
