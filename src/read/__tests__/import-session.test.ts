import {expect, test} from 'bun:test'
import {createImportSessions, type ImportSource} from '../import-session'
import type {ImportOccupancy, ImportPort} from '../import-plan'

const target = {server: 'https://example.com', account: 'test', path: ['parent'], signer: 'test-key'}
const source: ImportSource = {
  source: 'folder', sourceName: 'Writing', skipped: 0,
  candidates: ['first', 'second', 'third'].map((name) => ({title: name, blocks: [], path: [name]})),
}

function fixture() {
  const occupied = new Map<string, ImportOccupancy>()
  const writes: string[] = []
  const state = {failure: '', beforeWrite: async () => {}}
  const port: ImportPort = {
    authorize: async () => true,
    inspect: async (_, path) => occupied.get(path.join('/')) ?? {kind: 'free'},
    publish: async (_, entry) => {
      await state.beforeWrite()
      const path = entry.destination.join('/')
      if (path === state.failure) throw new Error('Fixture write failed')
      writes.push(path)
      occupied.set(path, {kind: 'document', version: 'created'})
      return {address: `hm://test/${path}`}
    },
  }
  return {port, occupied, writes, state, imports: createImportSessions(port)}
}

test('cancel during preparation discards a late picker reply and never publishes', async () => {
  const {imports, writes} = fixture()
  const old = imports.open(target)!
  let resolve!: (source: ImportSource) => void
  const pending = old.prepare(() => new Promise((done) => { resolve = done }))
  expect(old.snapshot().phase).toBe('preparing')
  old.dismiss()
  const fresh = imports.open(target)!
  resolve(source)
  await pending
  await old.confirm()
  await old.prepare(async () => source)
  expect(fresh.snapshot().phase).toBe('source')
  expect(writes).toEqual([])
})

test('preview is read-only and cancel after preview cannot confirm a stale session', async () => {
  const {imports, writes} = fixture()
  const picked = imports.open(target)!
  await picked.prepare(async () => source)
  expect(picked.sheet()).toMatchObject({phase: 'preview', sourceName: 'Writing', destination: '/parent', rows: [
    {title: 'first', path: '/parent/first', overwrite: false},
    {title: 'second', path: '/parent/second', overwrite: false},
    {title: 'third', path: '/parent/third', overwrite: false},
  ]})
  expect(picked.snapshot()).toMatchObject({phase: 'preview', plan: {target, ready: [{title: 'first'}, {title: 'second'}, {title: 'third'}]}})
  expect(writes).toEqual([])
  picked.dismiss()
  await picked.confirm()
  expect(writes).toEqual([])
})

test('running job survives dismissal, stays with its destination and rejects duplicate confirmation', async () => {
  const {imports, writes, state} = fixture()
  let release!: () => void
  const pause = new Promise<void>((done) => { release = done })
  state.beforeWrite = () => pause
  const job = imports.open(target)!
  await job.prepare(async () => source)
  const running = job.confirm()
  expect(job.snapshot()).toMatchObject({phase: 'running', completed: 0, total: 3})
  job.dismiss()
  expect(imports.open({...target, path: [...target.path]})).toBe(job)
  expect(imports.open({...target, path: ['another-parent']})).not.toBe(job)
  expect(imports.open({...target, server: 'https://example.org'})).not.toBe(job)
  expect(imports.open({...target, signer: 'another-key'})).toBeUndefined()
  await job.confirm()
  release()
  await running
  expect(job.snapshot().phase).toBe('complete')
  expect(writes).toEqual(['parent/first', 'parent/second', 'parent/third'])
})

test('partially published results survive fresh preview and retry without rewriting successes', async () => {
  const {imports, writes, state} = fixture()
  state.failure = 'parent/second'
  const job = imports.open(target)!
  await job.prepare(async () => source)
  await job.confirm()
  expect(job.snapshot()).toMatchObject({
    phase: 'partial', published: [{title: 'first'}],
    outcome: {failed: {entry: {title: 'second'}, reason: 'Fixture write failed'}, unattempted: [{title: 'third'}]},
  })
  expect(job.sheet()).toMatchObject({error: 'second: Fixture write failed', unattempted: ['third']})
  state.failure = ''
  await job.retryRemaining()
  expect(job.snapshot()).toMatchObject({phase: 'preview', overwrite: false, plan: {ready: [{title: 'second'}, {title: 'third'}]}})
  expect(writes).toEqual(['parent/first'])
  await job.confirm()
  expect(job.snapshot()).toMatchObject({phase: 'complete', published: [{title: 'first'}, {title: 'second'}, {title: 'third'}]})
  expect(writes).toEqual(['parent/first', 'parent/second', 'parent/third'])
})

test('WordPress collisions require both writer support and fresh overwrite consent', async () => {
  const {imports, port, occupied, state, writes} = fixture()
  occupied.set('parent/second', {kind: 'document', version: 'old'})
  const wxr = async (): Promise<ImportSource> => ({...source, source: 'wxr'})
  const unsupported = imports.open(target)!
  await unsupported.prepare(wxr)
  await unsupported.setOverwrite(true)
  expect(unsupported.sheet()).toMatchObject({isWordpress: true, overwriteAvailable: false})
  expect(unsupported.snapshot()).toMatchObject({phase: 'preview', overwrite: false, plan: {skipped: [{title: 'second'}]}})

  const guarded = createImportSessions(port, {allowOverwrite: true}).open(target)!
  await guarded.prepare(wxr)
  await guarded.setOverwrite(true)
  expect(guarded.snapshot()).toMatchObject({phase: 'preview', overwrite: true, plan: {ready: [{title: 'first'}, {title: 'second', expectedVersion: 'old'}, {title: 'third'}]}})
  state.failure = 'parent/second'
  await guarded.confirm()
  await guarded.retryRemaining()
  expect(guarded.snapshot()).toMatchObject({phase: 'preview', overwrite: false, plan: {skipped: [{title: 'second'}], ready: [{title: 'third'}]}})
  expect(writes).toEqual(['parent/first'])
})
