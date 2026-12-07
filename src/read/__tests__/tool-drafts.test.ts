import {describe, expect, test} from 'bun:test'
import {checkToolDraftBase, ToolDraftStore} from '../tool-drafts'

class Files {
  bytes?: Uint8Array
  failWrite = false
  writes = 0
  async readFile() {
    if (!this.bytes) throw Object.assign(new Error('Not found'), {code: 'ENOENT'})
    return this.bytes
  }
  async atomicWriteFile(_path: string, bytes: Uint8Array) {
    if (this.failWrite) throw new Error('Disk full')
    this.bytes = bytes
    this.writes++
  }
}

const view = {editor: 'writer', tool: 'hm://owner/tools/forecast', canWrite: true, pinned: false}
const other = {...view, editor: 'other-writer'}
const anotherTool = {...view, tool: 'hm://owner/tools/format'}

describe('local tool drafts', () => {
  test('reopens the same edit overlay with its original base and preserves unknown schema terms', async () => {
    const files = new Files()
    const inputSchema = {type: 'struct', extension: {opaque: true}}
    const edits = {name: 'Forecast', source: 'export default () => "rain"', inputSchema, outputSchema: null}
    await new ToolDraftStore().save(files, view, 'v1', {...edits, ...{privateConfig: {token: 'not a declaration'}}})
    expect(await new ToolDraftStore().load(files, view)).toEqual({editor: view.editor, tool: view.tool, baseVersion: 'v1', edits})
    expect(new TextDecoder().decode(files.bytes)).not.toContain('token')
  })

  test('does not reveal or change a draft as another identity, viewer or historical view', async () => {
    const store = new ToolDraftStore()
    const files = new Files()
    await store.save(files, view, 'v1', {source: 'draft'})
    for (const hidden of [other, anotherTool, {...view, pinned: true}, {...view, canWrite: false}]) {
      expect(await store.load(files, hidden)).toBeNull()
    }
    await expect(store.discard(files, {...view, pinned: true})).rejects.toThrow('Cannot edit')
    await expect(store.save(files, {...view, canWrite: false}, 'v1', {name: 'oops'})).rejects.toThrow('Cannot edit')
    expect(files.writes).toBe(1)
  })

  test('orders concurrent autosaves and removes only the explicitly discarded draft', async () => {
    const store = new ToolDraftStore()
    const files = new Files()
    await Promise.all([
      store.save(files, view, 'v1', {name: 'first'}),
      store.save(files, other, 'v1', {name: 'separate identity'}),
      store.save(files, anotherTool, 'v1', {name: 'separate tool'}),
      store.save(files, view, 'v1', {name: 'latest'}),
    ])
    expect((await store.load(files, view))?.edits.name).toBe('latest')
    await Promise.all([store.save(files, view, 'v1', {name: 'last queued save'}), store.discard(files, view)])
    expect(await store.load(files, view)).toBeNull()
    expect((await store.load(files, other))?.edits.name).toBe('separate identity')
    expect((await store.load(files, anotherTool))?.edits.name).toBe('separate tool')
  })

  test('does not replace the original base after a newer publication', async () => {
    const store = new ToolDraftStore()
    const files = new Files()
    await store.save(files, view, 'b.a', {name: 'keep my changes'})
    expect(checkToolDraftBase({baseVersion: 'b.a'}, 'a.b')).toBe('current')
    expect(checkToolDraftBase({baseVersion: 'b.a'}, 'c')).toBe('stale')
    expect(checkToolDraftBase({baseVersion: 'b.a'}, '')).toBe('unknown')
    await expect(store.save(files, view, 'c', {name: 'do not replace'})).rejects.toThrow('base')
    expect((await store.load(files, view))?.edits.name).toBe('keep my changes')
  })

  test('keeps the last save on write failure and permits a later retry', async () => {
    const store = new ToolDraftStore()
    const files = new Files()
    await store.save(files, view, 'v1', {name: 'saved'})
    files.failWrite = true
    await expect(store.save(files, view, 'v1', {name: 'retry me'})).rejects.toThrow('Disk full')
    expect((await store.load(files, view))?.edits.name).toBe('saved')
    files.failWrite = false
    await store.save(files, view, 'v1', {name: 'retry me'})
    expect((await store.load(files, view))?.edits.name).toBe('retry me')
  })

  test('fails closed instead of treating unreadable storage as an empty file', async () => {
    const store = new ToolDraftStore()
    const files = new Files()
    files.bytes = new Uint8Array([255])
    await expect(store.load(files, view)).rejects.toThrow()
    await expect(store.save(files, view, 'v1', {name: 'do not overwrite'})).rejects.toThrow()
    expect(files.writes).toBe(0)
    expect(files.bytes).toEqual(new Uint8Array([255]))
  })
})
