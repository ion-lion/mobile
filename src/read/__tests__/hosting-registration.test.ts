import {expect, test} from 'bun:test'
import {registerHostingSite} from '../hosting-registration'

const siteUrl = 'https://space.example.test'
const gatewayUrl = 'https://gateway.example.test'
const input = {siteUrl, gatewayUrl, setupUrl: `${siteUrl}/hm/register?secret=setup%2Bkey`, accountUid: 'space-account', version: 'root-version'}
const target = {peerId: 'site-peer', addrs: ['/dns4/site.example.test/tcp/5500']}
const source = {peerId: 'gateway-peer', addrs: ['/dns4/gateway.example.test/tcp/5500']}
const claimed = {...target, registeredAccountUid: input.accountUid}
const found = {json: {state: 'found', version: input.version}}

function fixture(...responses: Array<object | Response | Error>) {
  const requests: Request[] = []
  const options: RequestInit[] = []
  const request: typeof fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      options.push(init ?? {})
      requests.push(new Request(url, init))
      const response = responses.shift()
      if (response instanceof Error) throw response
      if (response instanceof Response) return response
      if (!response) throw new Error('Unexpected request')
      return Response.json(response)
    },
    {preconnect: () => {}},
  )
  return {requests, options, request}
}

test('registers against the confirmed site using the gateway peer, then confirms claim and revision', async () => {
  const {request, requests, options} = fixture(target, source, found, {message: 'Success'}, claimed, found)
  expect(await registerHostingSite(input, request)).toBe(siteUrl)
  const discovery = `/api/DiscoveryStatus?uid=${input.accountUid}&path=&v=${input.version}`
  expect(requests.map((r) => [r.method, r.url])).toEqual([
    ['GET', `${siteUrl}/hm/api/config`], ['GET', `${gatewayUrl}/hm/api/config`], ['GET', gatewayUrl + discovery],
    ['POST', `${siteUrl}/hm/api/register`], ['GET', `${siteUrl}/hm/api/config`], ['GET', siteUrl + discovery],
  ])
  expect(await requests[3].json()).toEqual({accountUid: input.accountUid, registrationSecret: 'setup+key', ...source})
  expect(options.every((init) => init.credentials === 'omit' && init.cache === 'no-store')).toBe(true)
  for (const r of requests) {
    expect(r.headers.has('Authorization')).toBe(false)
    expect(r.redirect).toBe('error')
    expect(r.url).not.toContain('secret')
  }
})

test('same-daemon registration still requires the revision and never sends dial addresses', async () => {
  const {request, requests} = fixture(target, {peerId: target.peerId}, found, {message: 'Success'}, claimed, found)
  expect(await registerHostingSite(input, request)).toBe(siteUrl)
  expect(await requests[3].json()).toEqual({
    accountUid: input.accountUid, registrationSecret: 'setup+key', peerId: target.peerId, addrs: [],
  })
})

test('rejects a setup URL that could disclose the secret to a different origin', async () => {
  const {request, requests} = fixture()
  for (const setupUrl of [
    input.setupUrl.replace(siteUrl, 'https://other.example.test'),
    input.setupUrl.replace('https:', 'http:'),
    input.setupUrl.replace('https://', 'https://user@'),
    input.setupUrl.replace('/hm/register', '/hm/api/register'),
    `${input.setupUrl}&secret=another`,
  ]) {
    await expect(registerHostingSite({...input, setupUrl}, request)).rejects.toMatchObject({code: 'invalid-input'})
  }
  expect(requests).toHaveLength(0)
})

test('refuses to overwrite a different account and never posts without source evidence', async () => {
  const {request, requests} = fixture(
    {...target, registeredAccountUid: 'different-account'},
    target, {...source, addrs: []},
    target, source, {json: {state: 'found', version: 'different-version'}},
  )
  await expect(registerHostingSite(input, request)).rejects.toMatchObject({code: 'wrong-account'})
  await expect(registerHostingSite(input, request)).rejects.toMatchObject({code: 'source-unavailable'})
  await expect(registerHostingSite(input, request)).rejects.toMatchObject({code: 'source-unavailable'})
  expect(requests).toHaveLength(6)
  expect(requests.every((r) => r.method === 'GET')).toBe(true)
})

test('pending sync is retryable without replaying registration or misreporting a different revision', async () => {
  const {request, requests} = fixture(
    target, source, found, {message: 'Success'}, claimed, {json: {state: 'pending'}},
    claimed, {json: {state: 'found', version: 'old-version'}},
    claimed, found,
  )
  await expect(registerHostingSite(input, request)).rejects.toMatchObject({code: 'sync-pending'})
  await expect(registerHostingSite(input, request)).rejects.toMatchObject({code: 'sync-pending'})
  expect(await registerHostingSite(input, request)).toBe(siteUrl)
  expect(requests.filter((r) => r.method === 'POST')).toHaveLength(1)
})

test('an OK registration response alone is not proof of a claim', async () => {
  const {request, requests} = fixture(target, source, found, {message: 'Success'}, target, found)
  await expect(registerHostingSite(input, request)).rejects.toMatchObject({code: 'unconfirmed'})
  expect(requests).toHaveLength(5)
})

test('redirects, malformed responses and network exceptions fail without surfacing setup data', async () => {
  const message = 'Could not confirm site registration. Try again with the same setup link.'
  for (const failure of [
    Response.redirect('https://other.example.test', 307),
    new Response('private setup+key', {status: 500}),
    {message: 'private setup+key'},
    new Error('transport with private setup+key'),
  ]) {
    const {request, requests} = fixture(target, source, found, failure)
    await expect(registerHostingSite(input, request)).rejects.toMatchObject({code: 'unconfirmed', message})
    expect(requests).toHaveLength(4)
  }
})
