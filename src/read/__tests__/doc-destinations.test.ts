import {expect, test} from 'bun:test'
import {docDestinations} from '../doc-destinations'

const server = 'https://seed.example'
const account = 'z6MkA'
const writer = 'z6MkB'
const agent = 'z6MkC'
const missing = 'z6MkD'
const redirect = 'z6MkE'
const denied = 'z6MkF'
const root = (uid: string) => `hm://${uid}`
const row = (uid: string, name = '') => ({id: {uid, path: []}, metadata: {name}})
const home = (uid: string, name = '') => ({type: 'document', id: {uid, path: []}, document: {account: uid, path: '', metadata: {name}}})
const cap = (uid: string, overrides: Record<string, unknown> = {}) =>
  ({id: 'capability', account: uid, delegate: account, role: 'WRITER', path: '', ...overrides})

test('lists only verified home documents with applicable grants, once each and in list order', async () => {
  const probed: string[] = []
  const read: string[] = []
  const result = await docDestinations(server, account, 'visit-1', async (origin, endpoint, params) => {
    expect(origin).toBe(server)
    if (endpoint === 'ListAccounts') {
      expect(params).toEqual({})
      return {accounts: [row(writer), row(agent, 'Listed name'), row(account), row(writer), row(missing), row(redirect), row(denied)]}
    }
    if (endpoint === 'ListCapabilities') {
      const id = params.targetId as string
      expect(params).toEqual({targetId: id})
      expect(id).toMatch(/^hm:\/\/z6Mk[B-F]$/)
      probed.push(id)
      const uid = id.slice(5)
      if (uid === denied) return {capabilities: [
        cap(uid, {role: 'NONE'}), cap(uid, {delegate: writer}), cap(writer), cap(uid, {id: ''}),
        cap(uid, {path: '/docs'}), cap(uid, {isExact: true}), cap(uid, {noRecursive: true}),
      ]}
      return {capabilities: [cap(uid, uid === agent ? {role: 'AGENT'} : {})]}
    }
    if (endpoint === 'Resource') {
      const id = params.id as string
      expect(params).toEqual({id})
      read.push(id)
      const uid = id.slice(5)
      if (uid === missing || uid === redirect) return {id: {uid, path: []}, type: uid === missing ? 'not-found' : 'redirect'}
      return home(uid, uid === account ? 'My home' : uid === writer ? 'Writer space' : '')
    }
    throw new Error(`Unexpected endpoint ${endpoint}`)
  })
  expect(result).toEqual({visit: 'visit-1', spaces: [
    {uid: account, title: 'My home'}, {uid: writer, title: 'Writer space'}, {uid: agent, title: 'Listed name'},
  ], error: ''})
  expect(probed).toEqual([writer, agent, missing, redirect, denied].map(root))
  expect(read.sort()).toEqual([account, writer, agent, missing, redirect].map(root))
})

test('keeps the existing own home when account listing fails', async () => {
  const result = await docDestinations(server, account, 'visit-2', async (_, endpoint) => {
    if (endpoint === 'ListAccounts') throw new Error('Unavailable')
    expect(endpoint).toBe('Resource')
    return home(account)
  })
  expect(result).toEqual({visit: 'visit-2', spaces: [{uid: account, title: account}], error: 'Could not list other spaces: Unavailable'})
})

test('keeps good delegated results when own read and other delegated probes fail', async () => {
  const result = await docDestinations(server, account, 'visit-3', async (_, endpoint, params) => {
    if (endpoint === 'ListAccounts') return {accounts: [row(writer), row(agent), row(denied)]}
    if (endpoint === 'ListCapabilities') {
      const uid = (params.targetId as string).slice(5)
      if (uid === agent) throw new Error('Capabilities unavailable')
      return {capabilities: [cap(uid)]}
    }
    if (params.id === root(account)) return {type: 'error', id: {uid: account}, message: 'Home unavailable'}
    // An HTTP success that returns a different document is not evidence of a home at the requested address.
    return home(writer, 'Writer space')
  })
  expect(result).toEqual({visit: 'visit-3', spaces: [{uid: writer, title: 'Writer space'}],
    error: 'Could not read your home: Home unavailable Could not check 2 delegated space(s): Capabilities unavailable'})
})

test('bounds the number of probes and concurrent candidate requests without inventing a missing own home', async () => {
  let probes = 0
  let active = 0
  let peak = 0
  const rows = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkm'.split('').map(c => row(`z6MkZ${c}`))
  const result = await docDestinations(server, account, 'visit-4', async (_, endpoint) => {
    if (endpoint === 'ListAccounts') return {accounts: rows}
    if (endpoint === 'Resource') return {type: 'not-found', id: {uid: account}}
    expect(endpoint).toBe('ListCapabilities')
    probes++
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return {capabilities: []}
  })
  expect(probes).toBe(32)
  expect(peak).toBe(4)
  expect(result).toEqual({visit: 'visit-4', spaces: [], error: 'Only the first 32 other known accounts were checked.'})
})
