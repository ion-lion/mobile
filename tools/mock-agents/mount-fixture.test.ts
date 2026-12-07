import {expect, test} from 'bun:test'
import {encodeAgentEnvelope} from '../../src/agents/envelope'
import {decode, encode} from '../../src/crypto/cbor'
import {keyPairFromPrivateKey, sign} from '../../src/crypto/primitives'

const signer = (seed: number) => {
  const pair = keyPairFromPrivateKey(new Uint8Array(32).fill(seed))
  return {...pair, sign: (bytes: Uint8Array) => sign(pair.privateKey, bytes)}
}
const owner = signer(7)
const other = signer(11)
const dedicated = '/mount-dedicated'
const shared = '/mount-shared'
const sibling = '/mount-shared-sibling'
const id = (path: string) => `hm://${owner.accountId}${path}`

test('mounted runtime uses signed actions, preserves identities and restores legacy mode', async () => {
  expect(owner.accountId).toBe('z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z')
  const process = Bun.spawn([Bun.argv[0], new URL('./server.ts', import.meta.url).pathname], {
    env: {...Bun.env, MOCK_AGENTS_PORT: '0'},
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const stream = process.stdout.getReader()
  try {
    let output = ''
    let location: string | undefined
    for (;;) {
      const chunk = await stream.read()
      if (chunk.done) throw new Error('Mock runtime exited before listening')
      output += new TextDecoder().decode(chunk.value)
      location = /http:\/\/localhost:(\d+)\n/.exec(output)?.[1]
      if (location) break
    }
    const url = `http://127.0.0.1:${location}`
    const dev = (endpoint: string, body = {}) =>
      fetch(`${url}/dev/${endpoint}`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify(body),
      })
    async function send(action: Record<string, unknown>, key = owner, corrupt = false) {
      let body = encodeAgentEnvelope(key, action, Date.now())
      if (corrupt) {
        const envelope = decode<{sig: Uint8Array}>(body)
        envelope.sig[0] ^= 1
        body = encode(envelope)
      }
      const response = await fetch(`${url}/api/message`, {method: 'POST', body: body as BodyInit})
      return {status: response.status, reply: decode<any>(new Uint8Array(await response.arrayBuffer()))}
    }
    const list = async (key = owner) => (await send({_: 'ListAgents'}, key)).reply.agents
    const identities = async (key = owner) => (await send({_: 'ListSigningIdentities'}, key)).reply.identities
    const get = (path: string, key = owner) => send({_: 'GetAgent', agentId: id(path)}, key)
    const remove = (path: string, key = owner) => send({_: 'DeleteAgent', agentId: id(path)}, key)
    async function check(path: string, label: string, listed = true, updates = 0, deletes = 0) {
      const expected = {path, label, listed, updates, deletes}
      const res = await dev('mount-check', expected)
      expect(await res.json()).toEqual({ok: true, actual: expected})
      expect(res.status).toBe(200)
    }

    expect((await list()).map((agent: any) => agent.id)).toEqual(['mock-agent-1'])
    expect((await dev('mount-reset', {unexpected: true})).status).toBe(400)
    expect((await dev('mount-reset')).status).toBe(200)
    expect((await list()).map((agent: any) => agent.id)).toEqual(['mock-agent-1', ...[dedicated, shared, sibling].map(id)])
    const detail = (await get(dedicated)).reply.agent
    expect(detail).toMatchObject({
      id: id(dedicated), account: owner.accountId, accessRole: 'owner', definition: {name: 'Dedicated fixture'},
    })
    const sharedKey = (await get(shared)).reply.agent.definition.signingKey
    expect((await get(sibling)).reply.agent.definition.signingKey).toBe(sharedKey)
    expect(detail.definition.signingKey).not.toBe(sharedKey)
    expect((await get(dedicated, other)).status).toBe(404)
    expect((await get(dedicated, other)).reply._).toBe('Error')
    expect((await list(other)).map((agent: any) => agent.id)).toEqual(['mock-agent-1'])
    expect(await identities(other)).toEqual([])
    await check(dedicated, 'Dedicated fixture')
    await check(shared, 'Shared fixture')

    const name = detail.definition.signingKey
    const initial = (await identities()).find((identity: any) => identity.name === name)
    const update = {_: 'UpdateSigningIdentity', name, label: 'Renamed fixture'}
    expect((await send(update, other)).status).toBe(404)
    expect((await send(update, owner, true)).reply.message).toContain('Invalid signature')
    await check(dedicated, 'Dedicated fixture')
    const identity = {...initial, label: update.label}
    expect(await send(update)).toEqual({status: 200, reply: {_: 'UpdateSigningIdentityResponse', identity}})
    await check(dedicated, update.label, true, 1)
    await check(shared, 'Shared fixture')
    expect((await dev('mount-check', {path: dedicated, label: 'stale', listed: true, updates: 1, deletes: 0})).status).toBe(409)

    expect((await dev('mount-deny-next-delete')).status).toBe(200)
    expect((await remove(dedicated, other)).status).toBe(404)
    expect(await remove(dedicated)).toEqual({
      status: 403,
      reply: {_: 'Error', message: 'The mock refused to delete this mounted agent.'},
    })
    await check(dedicated, update.label, true, 1)
    expect(await remove(dedicated)).toEqual({status: 200, reply: {_: 'DeleteAgentResponse', agentId: id(dedicated)}})
    await check(dedicated, update.label, false, 1, 1)
    expect((await get(dedicated)).status).toBe(404)
    expect((await remove(dedicated)).status).toBe(404)
    expect(await identities()).toContainEqual(identity)
    expect((await list()).map((agent: any) => agent.id)).not.toContain(id(dedicated))
    expect((await remove(shared)).status).toBe(200)
    await check(shared, 'Shared fixture', false, 0, 1)
    await check(sibling, 'Shared fixture')

    expect((await dev('mount-reset')).status).toBe(200)
    await check(dedicated, 'Dedicated fixture')
    await check(shared, 'Shared fixture')
    expect((await dev('reset')).status).toBe(200)
    expect((await list()).map((agent: any) => agent.id)).toEqual(['mock-agent-1'])
    expect(await identities()).toEqual([])
    expect((await dev('mount-check', {path: dedicated})).status).toBe(404)
    expect((await send({_: 'ListSessions'})).reply.sessions[0].id).toBe('mock-session')
  } finally {
    process.kill()
    await process.exited
    stream.releaseLock()
  }
})
