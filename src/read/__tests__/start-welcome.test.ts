import {expect, test} from 'bun:test'
import {loadStartWelcome, saveStartWelcome} from '../start-welcome'

test('a missing preference is eligible; saving completion is durable and idempotent', async () => {
  let saved: Uint8Array | undefined
  const fs = {
    async readFile() {
      if (!saved) throw Object.assign(new Error('missing'), {code: 'ENOENT'})
      return saved
    },
    async atomicWriteFile(_path: string, bytes: Uint8Array) {
      saved = bytes
    },
  }
  expect(await loadStartWelcome(fs)).toEqual({ready: true, done: false})
  await saveStartWelcome(fs)
  await saveStartWelcome(fs)
  expect(await loadStartWelcome({...fs})).toEqual({ready: true, done: true})
})

test('unreadable or malformed preferences are not mistaken for fresh installs', async () => {
  await expect(loadStartWelcome({readFile: async () => { throw new Error('unreadable') }})).rejects.toThrow('unreadable')
  await expect(loadStartWelcome({readFile: async () => new Uint8Array()})).rejects.toThrow('Invalid Start welcome preference')
})

test('failed writes reject so the caller can offer a retry', async () => {
  await expect(saveStartWelcome({atomicWriteFile: async () => { throw new Error('write failed') }})).rejects.toThrow('write failed')
})
