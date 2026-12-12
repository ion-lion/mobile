import {expect, spyOn, test} from 'bun:test'
import {accountIdFromSeed} from '../../crypto'
import {keyPairFromPrivateKey} from '../../crypto/primitives'
import {saveKey} from '../../identity'
import {docActionSources as actions} from '../doc-actions'

const server = 'https://fixture.example'
const seed = new Uint8Array(32).fill(54), account = accountIdFromSeed(seed)
const parent = `hm://${account}`, address = `${parent}/caf%C3%A9`, path = ['café']
const revision = 'bafyreib3ue4evj2cb6ucorec3rbkwfhf4zjp3sfvltulgme72psloimvg4'
function fixture() {
  let raw = ''
  const store = {get: () => raw, set: (_: string, v: string) => {raw = v}, forget: () => {raw = ''}}
  saveKey(store, keyPairFromPrivateKey(seed), 'Writer', 12345)
  const files = new Map<string, Uint8Array>()
  const storage = {fs: {
    mkdir: async () => {}, atomicWriteFile: async (p: string, b: Uint8Array) => {files.set(p, b)},
    readFile: async (p: string) => {if (!files.has(p)) throw new Error('Missing draft'); return files.get(p)!},
  }}
  return {store, storage, files}
}

test('access and duplicate use the selected key and displayed revision; draft reopens without another network request', async () => {
  const {store, storage, files} = fixture()
  const mock = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    expect(url.origin + url.pathname).toBe(`${server}/api/Resource`)
    expect(url.searchParams.get('id')).toBe(`${address}?v=${revision}`)
    expect(init?.method ?? 'GET').toBe('GET')
    return Response.json({id: {uid: account, path}, type: 'document', document: {
      account, path: '/café', version: revision, visibility: 'PRIVATE', metadata: {name: 'Notes'}, content: [],
    }})
  })
  try {
    expect(await actions.docActionsAccess([server, account, address], store)).toEqual({canDuplicate: true})
    for (const value of [parent, `${address}?v=${revision}`, `${address}#block`, `${address}/:profile`, address.replace('hm://', 'https://')]) {
      expect(await actions.docActionsAccess([server, account, value], store)).toEqual({canDuplicate: false})
    }
    const args = [server, account, address, revision]
    const saved = await actions.docDuplicate(args, store, storage)
    expect(saved).toEqual({id: expect.any(String), title: 'Notes Copy', parent, visibility: 'PRIVATE', error: ''})
    expect(await actions.docDraft([account, saved.id], store, storage)).toEqual(saved)
    const other = accountIdFromSeed(new Uint8Array(32).fill(55))
    expect((await actions.docDraft([other, saved.id], store, storage)).error).not.toBe('')
    store.forget()
    expect(await actions.docActionsAccess([server, account, address], store)).toEqual({canDuplicate: false})
    expect((await actions.docDuplicate(args, store, storage)).id).toBe('')
    expect(files.size).toBe(1)
    expect(mock).toHaveBeenCalledTimes(1)
  } finally {mock.mockRestore()}
})

test('unknown outcome check only reads; unrecognized modes and missing publication time cannot send', async () => {
  const {store} = fixture()
  const mock = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({type: 'not-found', id: {uid: account, path: ['copy']}}))
  try {
    for (const mode of ['retry', '']) {
      expect((await actions.docRepublish([server, account, address, parent, 'copy', mode, 12345], store)).status).toBe('failed')
    }
    expect((await actions.docRepublish([server, account, address, parent, 'copy', 'publish', 0], store)).status).toBe('failed')
    expect(mock).not.toHaveBeenCalled()
    expect((await actions.docRepublish([server, account, address, parent, 'copy', 'check', 0], store)).status).toBe('unconfirmed')
    expect(mock).toHaveBeenCalledTimes(1)
    expect(mock.mock.calls[0]![1]?.method ?? 'GET').toBe('GET')
  } finally {mock.mockRestore()}
})
