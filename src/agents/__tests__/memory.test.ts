import {expect, test} from 'bun:test'
import {parseSeedAddress} from '../../read/address'
import {memoryHref, memoryTarget, memoryTargetFromAddress, readMemoryDirectory, readMemoryFile} from '../memory'
import {chatRows} from '../model'
import {resolveToolRowSummary} from '../tool-summary'

const agentDoc = 'hm://z6MkpVa5nMUR5ZaUEyV1SE48KTNbwTuHRd83RwLgMKc4nGU3/team/helper'
const agentId = 'fixture-agent'
const path = 'notes/a b%2F.md'
const meta = {path, size: 4, updatedAt: 1796640374695, mimeType: 'text/markdown'}

test('desktop nested file query decodes exactly once and stays distinct from the agent document', () => {
  const address = parseSeedAddress(`${agentDoc}/:memory?file=notes%2Fa+b%252F.md`)
  expect(address).toMatchObject({target: {path: ['team', 'helper']}})
  expect(memoryTargetFromAddress(address)).toEqual({kind: 'file', path})
  expect(memoryTargetFromAddress(parseSeedAddress(`${agentDoc}/:memory`))).toEqual({kind: 'directory', path: ''})
  for (const suffix of [':memory?file', ':memory?file=', ':memory?file=one&file=two', ':memory?file=notes%2F..%2Fx', ':tools?file=a']) {
    expect(memoryTargetFromAddress(parseSeedAddress(`${agentDoc}/${suffix}`))).toBeNull()
  }
})

test('row paths are exact, non-empty for files, and relative to memory', () => {
  for (const value of ['', '/x', 'x/', 'a//b', './x', 'a/../b', 'a\\b', 'a\0b', 'é'.repeat(257), 'a/'.repeat(16) + 'b']) {
    expect(memoryTarget('file', value)).toBeNull()
  }
  expect(memoryTarget('file', path)).toEqual({kind: 'file', path})
})

test('directory requests list one level, preserve metadata, and omit path at root', async () => {
  const root = await readMemoryDirectory(async (action) => {
    expect(action).toEqual({_: 'ListAgentMemoryDir', agentId})
    return {_: 'ListAgentMemoryDirResponse', agentId, path: '', entries: [{path: 'notes', type: 'dir', size: 0, updatedAt: 1}]}
  }, agentId, '')
  expect(root).toMatchObject([{path: 'notes', type: 'dir', size: 0, updatedAt: 1}])
  const nested = await readMemoryDirectory(async (action) => {
    expect(action).toEqual({_: 'ListAgentMemoryDir', agentId, path: 'notes'})
    return {_: 'ListAgentMemoryDirResponse', agentId, path: 'notes', entries: [{...meta, type: 'file'}]}
  }, agentId, 'notes')
  expect(nested).toEqual([{...meta, type: 'file'}])
})

test('directory rejects stale agent or path and invalid, duplicate or out-of-level entries', async () => {
  const entry = {...meta, type: 'file'}
  const reply = {_: 'ListAgentMemoryDirResponse', agentId, path: 'notes', entries: [entry]}
  for (const corrupt of [{agentId: 'another'}, {path: ''}, {entries: [entry, entry]},
      {entries: [{...entry, path: 'notes/sub/file'}]}, {entries: [{...entry, size: -1}]}]) {
    await expect(readMemoryDirectory(async () => ({...reply, ...corrupt}), agentId, 'notes')).rejects.toThrow()
  }
})

test('read keeps text and raw binary distinct and rejects a reply belonging to a different file', async () => {
  const text = {...meta, encoding: 'utf8', content: 'note'}
  const binary = {...meta, encoding: 'binary', data: new Uint8Array([0xff, 0, 1, 2])}
  for (const file of [text, binary]) {
    await expect(readMemoryFile(async (action) => {
      expect(action).toEqual({_: 'ReadAgentMemoryFile', agentId, path})
      return {_: 'ReadAgentMemoryFileResponse', agentId, file}
    }, agentId, path)).resolves.toEqual(file)
  }
  for (const file of [{...text, path: 'other.md'}, {...binary, data: [0, 1]}, {...binary, size: 20}]) {
    await expect(readMemoryFile(async () => ({_: 'ReadAgentMemoryFileResponse', agentId, file}), agentId, path)).rejects.toThrow()
  }
})

test('tool rows keep valid nested targets and never link an invalid returned path', () => {
  expect(resolveToolRowSummary({name: 'read', args: {address: `~/memory/${path}`}})?.target).toEqual({type: 'memory', path})
  expect(resolveToolRowSummary({name: 'read', args: {address: '~/memory/../notes'}})?.target).toBeUndefined()
  expect(resolveToolRowSummary({name: 'write', args: {address: '~/memory/notes/file'}, rawOutput: {path: '../file'}})?.target).toBeUndefined()
})


test('folder addresses round-trip and a file link is tied to the conversation agent', () => {
  const directory = {kind: 'directory', path: 'notes/a b%2F'} as const
  expect(memoryTargetFromAddress(parseSeedAddress(memoryHref(agentDoc, directory)))).toEqual(directory)
  expect(memoryTargetFromAddress(parseSeedAddress(`${agentDoc}/:memory?file=x&dir=y`))).toBeNull()
  const event = {seq: 1, createdAt: 1, event: {type: 'tool_call', id: 'test', name: 'read', input: {address: `~/memory/${path}`}}}
  expect(chatRows([event], undefined, agentDoc)[0]?.url).toBe(`/d/${encodeURIComponent(memoryHref(agentDoc, {kind: 'file', path}))}`)
  expect(chatRows([event])[0]?.url).toBe('')
})
