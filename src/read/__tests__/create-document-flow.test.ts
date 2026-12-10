import {expect, test} from 'bun:test'
import {saveKey, type SecretStore} from '../../identity'
import {keyPairFromPrivateKey} from '../../crypto/primitives'
import {cidFromBytes} from '../../crypto/blob'
import {childWriterGrant, creationPermission, newCreationPublisher} from '../create-document-flow'
import {ChildAddressTaken, type NewDocumentInput} from '../publish-new-document'

const owner = keyPairFromPrivateKey(new Uint8Array(32).fill(42))
const writer = keyPairFromPrivateKey(new Uint8Array(32).fill(43))
const parent = {account: owner.accountId, path: ['notes', 'travel']}
const server = 'https://seed.example'
const id = cidFromBytes(new Uint8Array([42])).toString()
const grant = {id, delegate: writer.accountId, account: owner.accountId, role: 'WRITER', path: '/notes'}
const address = `hm://${owner.accountId}/notes/travel/new-page`
const input: NewDocumentInput = {server, signerAccount: writer.accountId, parent, title: 'New page', manualSegment: null, kind: 'document', capability: id, timestampMs: 1800000000000}

function makeStore() {
  const items = new Map<string, string>()
  const store: SecretStore = {get: k => items.get(k) ?? null, set: (k,v) => { items.set(k,v) }, forget: k => { items.delete(k) }}
  saveKey(store, owner, 'owner', 1)
  saveKey(store, writer, 'writer', 1)
  return store
}

test('creation permissions require a local key and scoped recursive write access', async () => {
  const store = makeStore()
  const request = async (_server: string, key: string, params: Record<string, unknown>) => {
    expect(key).toBe('ListCapabilities')
    expect(params.targetId).toBe(`hm://${owner.accountId}/notes/travel`)
    return {capabilities: [grant]}
  }
  expect(await creationPermission(store, server, owner.accountId, parent, request)).toEqual({allowed: true, capability: ''})
  expect(await creationPermission(store, server, writer.accountId, parent, request)).toEqual({allowed: true, capability: id})
  expect(await creationPermission(store, server, 'missing', parent, request)).toEqual({allowed: false, capability: ''})
  for (const patch of [{isExact: true}, {path: '/not'}, {delegate: owner.accountId}, {account: writer.accountId}, {role: 'ROLE_UNSPECIFIED'}, {id: 'invalid'}]) {
    expect(childWriterGrant([{...grant, ...patch}], writer.accountId, parent)).toBe('')
  }
})

test('uncertain publish retries the signed handle even if preflight would now say taken', async () => {
  let prepared = 0, preflights = 0, submitted = 0
  const publish = newCreationPublisher({
    request: async () => ({type: ++preflights === 1 ? 'not-found' : 'document', id: {uid: owner.accountId, path: [...parent.path, 'new-page']}}),
    prepare: async () => {
      prepared++
      return {address, version: id, submit: async () => { if (++submitted === 1) throw new Error('Connection lost.') }}
    },
  })
  const store = makeStore()
  expect(await publish(store, 'sheet', input)).toMatchObject({status: 'retry', error: 'Connection lost.'})
  expect((await publish(store, 'sheet', {...input, title: 'Edited'})).status).toBe('retry')
  expect(await publish(store, 'sheet', {...input, timestampMs: input.timestampMs + 10})).toMatchObject({address, status: 'published'})
  expect({prepared, preflights, submitted}).toEqual({prepared: 1, preflights: 1, submitted: 2})
})

test('a definitive create conflict leaves the sheet editable without retrying the rejected request', async () => {
  let submitted = 0
  const publish = newCreationPublisher({
    request: async (_, __, {id}: Record<string, unknown>) => ({type: 'not-found', id: {uid: owner.accountId, path: String(id).split('/').slice(3)}}),
    prepare: async () => ({address, version: id, submit: async () => { if (++submitted === 1) throw new ChildAddressTaken() }}),
  })
  const store = makeStore()
  expect((await publish(store, 'sheet', input)).status).toBe('taken')
  expect((await publish(store, 'sheet', {...input, manualSegment: 'another'})).status).toBe('published')
  expect(submitted).toBe(2)
})
