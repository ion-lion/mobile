import {expect, test} from 'bun:test'
import {importJob, previewImport, remainingImports, type ImportOccupancy, type ImportPort} from '../import-plan'

const target = {server: 'https://example.com', account: 'test', path: ['parent'], signer: 'test-key'}
const candidate = (name: string) => ({title: name, path: [name], blocks: []})
const a = candidate('first')
const b = candidate('second')
const c = candidate('third')
const files = {source: 'folder', overwrite: false} as const

function fixture() {
  const occ = new Map<string, ImportOccupancy>()
  const wrote: string[] = []
  const state = {permitted: true, failsOn: ''}
  const port: ImportPort = {
    authorize: async (requested) => state.permitted && requested.signer === target.signer,
    inspect: async (_, p) => occ.get(p.join('/')) ?? {kind: 'free'},
    publish: async (_, entry) => {
      const key = entry.destination.join('/')
      if (key === state.failsOn) throw new Error('Fixture publish failed')
      wrote.push(key)
      occ.set(key, {kind: 'document', version: 'new'})
      return {address: `hm://test/${key}`}
    },
  }
  return {occ, state, wrote, port}
}

test('preview never writes, skips duplicates and treats overwrite as WordPress-only consent', async () => {
  const {occ, port, wrote} = fixture()
  occ.set('parent/first', {kind: 'document', version: 'old'})
  occ.set('parent/third', {kind: 'reserved'})
  const plan = await previewImport(target, [a, b, c, b], {...files, overwrite: true}, port)
  expect(plan.ready.map((d) => d.path)).toEqual([b.path])
  expect(plan.skipped).toHaveLength(3)
  const wxr = await previewImport(target, [a, b, c], {source: 'wxr', overwrite: true}, port)
  expect(wxr.ready.map((d) => d.expectedVersion)).toEqual(['old', null])
  expect(wrote).toEqual([])
})

test('confirmation rechecks write access and the reviewed paths and versions', async () => {
  const {occ, state, port, wrote} = fixture()
  occ.set('parent/first', {kind: 'document', version: 'old'})
  const plan = await previewImport(target, [a, b], {source: 'wxr', overwrite: true}, port)
  occ.set('parent/first', {kind: 'document', version: 'other'})
  expect((await importJob(plan, port)()).failed?.reason).toContain('changed since preview')
  occ.set('parent/first', {kind: 'document', version: 'old'})
  state.permitted = false
  expect((await importJob(plan, port)()).failed?.reason).toContain('permission changed')
  expect(wrote).toEqual([])
})

test('partial failure reports progress and retries only remaining documents after a new preview', async () => {
  const {state, port, wrote} = fixture()
  state.failsOn = 'parent/second'
  const plan = await previewImport(target, [a, b, c], files, port)
  const run = importJob(plan, port)
  const progress: number[][] = []
  const outcome = await run((done, total) => progress.push([done, total]))
  expect(progress).toEqual([[0, 3], [1, 3]])
  expect(outcome.published).toEqual([{title: 'first', address: 'hm://test/parent/first'}])
  expect(outcome.failed?.reason).toBe('Fixture publish failed')
  expect(outcome.unattempted.map((d) => d.title)).toEqual(['third'])
  await expect(run()).rejects.toThrow('already started')
  state.failsOn = ''
  const retry = await previewImport(target, remainingImports(outcome), files, port)
  expect((await importJob(retry, port)()).published).toHaveLength(2)
  expect(wrote).toEqual(['parent/first', 'parent/second', 'parent/third'])
})
