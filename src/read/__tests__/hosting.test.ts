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
  const fetchStub: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      requests.push(new Request(input, init))
      const response = responses.shift()
      if (!response) throw new Error('Unexpected request')
      return response
    },
    {preconnect: () => {}},
  )
  return {requests, host: hostingClient('https://hosting.example.test', fetchStub)}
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
