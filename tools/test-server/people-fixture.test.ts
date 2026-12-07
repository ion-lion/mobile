import {afterAll, beforeAll, beforeEach, expect, test} from 'bun:test'
import {agentSignerFromSeed, encodeAgentEnvelope} from '../../src/agents/envelope'
import {decode} from '../../src/crypto/cbor'

const owner = agentSignerFromSeed(new Uint8Array(32).fill(0x07))
const outsider = agentSignerFromSeed(new Uint8Array(32).fill(0x08))
const agentId = 'hm://z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z/people-fixture'
const writer = 'z6MkiyprBRT7xXPeTZbhuapQLkG7BDNLY9FJ8MZtjjy9yYPk'
const candidate = 'z6MkiqzFtpX6mvoCBP6h2zAZkziagtwwC1sf1YEacysxUskL'
const ownerRow = {accountId: owner.accountId, role: 'owner', status: 'accepted'}
const writerRow = {accountId: writer, role: 'writer', status: 'accepted'}
let server: ReturnType<typeof start>
let base: string

function start() {
  return Bun.spawn([process.execPath, `${import.meta.dir}/../mock-agents/server.ts`], {
    env: {...process.env, MOCK_AGENTS_PORT: '0'},
    stdout: 'pipe',
    stderr: 'inherit',
  })
}

beforeAll(async () => {
  server = start()
  const reader = server.stdout.getReader()
  const decoder = new TextDecoder()
  let output = ''
  try {
    while (true) {
      const {done, value} = await reader.read()
      if (done) throw new Error(`Mock agents server exited before startup: ${output}`)
      output += decoder.decode(value, {stream: true})
      const match = output.match(/Mock agents server on http:\/\/localhost:(\d+)\n/)
      if (match) {
        base = `http://127.0.0.1:${match[1]}`
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
})

afterAll(async () => {
  if (!server) return
  server.kill()
  await server.exited
})

beforeEach(async () => {
  const response = await fetch(`${base}/dev/reset`, {method: 'POST'})
  expect(await response.json()).toEqual({ok: true})
})

async function send(type: string, fields = {}, signer = owner) {
  const response = await fetch(`${base}/api/message`, {
    method: 'POST',
    headers: {'Content-Type': 'application/cbor'},
    body: encodeAgentEnvelope(signer, {_: type, agentId, ...fields}, Date.now()) as BodyInit,
  })
  return decode<Record<string, unknown>>(new Uint8Array(await response.arrayBuffer()))
}

const roster = () => send('ListAgentCollaborators')

test('signed People changes read back and reset without adding the fixture to ListAgents', async () => {
  const initial = await roster()
  const defaultAgents = await send('ListAgents')
  expect(initial).toMatchObject({
    _: 'ListAgentCollaboratorsResponse',
    agentId,
    publicRead: false,
    publicChat: false,
    collaborators: [ownerRow, writerRow],
  })
  expect(await send('GetAgent')).toMatchObject({
    _: 'GetAgentResponse',
    agent: {id: agentId, account: owner.accountId, accessRole: 'owner'},
    sessionCount: 0,
  })
  expect(defaultAgents).toMatchObject({agents: [{id: 'mock-agent-1'}]})

  const pending = {accountId: candidate, role: 'reader', status: 'pending'}
  expect(await send('InviteAgentCollaborator', {accountId: candidate, role: 'reader'})).toMatchObject({
    _: 'InviteAgentCollaboratorResponse',
    collaborator: pending,
  })
  expect(await roster()).toMatchObject({collaborators: [ownerRow, writerRow, pending]})

  const demoted = {...writerRow, role: 'reader'}
  expect(await send('InviteAgentCollaborator', {accountId: writer, role: 'reader'})).toMatchObject({
    _: 'InviteAgentCollaboratorResponse',
    collaborator: demoted,
  })
  expect(await roster()).toMatchObject({collaborators: [ownerRow, demoted, pending]})
  for (const accountId of [candidate, writer]) {
    expect(await send('RemoveAgentCollaborator', {accountId})).toEqual({
      _: 'RemoveAgentCollaboratorResponse',
      agentId,
      accountId,
    })
  }
  expect(await roster()).toMatchObject({collaborators: [ownerRow]})
  expect(await send('ListAgents')).toEqual(defaultAgents)
  await send('SetAgentPublicRead', {publicRead: true})
  await send('SetAgentPublicChat', {publicChat: true})
  expect(await roster()).toMatchObject({publicRead: true, publicChat: true})
  await fetch(`${base}/dev/reset`, {method: 'POST'})
  expect(await roster()).toMatchObject({publicRead: false, publicChat: false, collaborators: [ownerRow, writerRow]})
})

test('People edits require a valid owner signature and target only the fixture', async () => {
  const initial = await roster()
  const edits = [
    ['InviteAgentCollaborator', {accountId: candidate, role: 'reader'}],
    ['RemoveAgentCollaborator', {accountId: writer}],
    ['SetAgentPublicRead', {publicRead: true}],
    ['SetAgentPublicChat', {publicChat: true}],
  ] as const
  const badSignature = {...owner, sign: () => new Uint8Array(64)}
  for (const [type, fields] of edits) {
    expect(await send(type, fields, outsider)).toMatchObject({_: 'Error', message: expect.stringContaining('owner')})
    expect(await send(type, fields, badSignature)).toMatchObject({_: 'Error'})
    expect(await send(type, {...fields, agentId: 'mock-agent-1'})).toMatchObject({
      _: 'Error',
      message: `Mock server does not implement ${type}`,
    })
  }
  expect(await roster()).toEqual(initial)
})

test('public chat requires public read; turning read off clears both flags', async () => {
  const state = {publicRead: false, publicChat: false}
  expect(await send('GetAgent', {}, outsider)).toEqual({_: 'Error', message: 'Agent not found'})
  expect(await send('SetAgentPublicChat', {publicChat: true})).toMatchObject({_: 'Error'})
  expect(await roster()).toMatchObject(state)
  expect(await send('SetAgentPublicRead', {publicRead: true})).toMatchObject({
    _: 'SetAgentPublicReadResponse',
    agent: {publicRead: true, publicChat: false},
  })
  expect(await send('GetAgent', {}, outsider)).toMatchObject({agent: {accessRole: 'reader'}})
  expect(await send('SetAgentPublicChat', {publicChat: true})).toMatchObject({
    _: 'SetAgentPublicChatResponse',
    agent: {publicRead: true, publicChat: true},
  })
  expect(await roster()).toMatchObject({publicRead: true, publicChat: true})
  expect(await send('GetAgent', {}, outsider)).toMatchObject({agent: {accessRole: 'chatter'}})
  expect(await send('SetAgentPublicRead', {publicRead: false})).toMatchObject({
    _: 'SetAgentPublicReadResponse',
    agent: state,
  })
  expect(await roster()).toMatchObject(state)
  expect(await send('GetAgent')).toMatchObject({agent: state})
  expect(await send('GetAgent', {}, outsider)).toEqual({_: 'Error', message: 'Agent not found'})
})

test('pending invitations appear only to the invitee and owner roster', async () => {
  const empty = {_: 'ListAgentInvitesResponse', invites: []}
  expect(await send('ListAgentInvites', {}, outsider)).toEqual(empty)
  await send('InviteAgentCollaborator', {accountId: outsider.accountId, role: 'reader'})
  expect(await send('GetAgent', {}, outsider)).toEqual({_: 'Error', message: 'Agent not found'})
  expect(await send('ListAgentInvites', {}, outsider)).toMatchObject({
    invites: [{agentId, ownerAccountId: owner.accountId, role: 'reader'}],
  })
  expect(await send('ListAgentInvites')).toEqual(empty)
  await send('SetAgentPublicRead', {publicRead: true})
  expect(await send('ListAgentCollaborators', {}, outsider)).toMatchObject({collaborators: [ownerRow, writerRow]})
  await send('RemoveAgentCollaborator', {accountId: outsider.accountId})
  expect(await send('ListAgentInvites', {}, outsider)).toEqual(empty)
})
