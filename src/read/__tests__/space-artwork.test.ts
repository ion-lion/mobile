import {afterEach, beforeEach, expect, mock, spyOn, test} from 'bun:test'
import {readStageArtwork, resolveArtworkForSave, type ArtworkStorage} from '../space-artwork'

const pick = {path: 'app:/tmp/picked/123-1.heic', name: 'Holiday.HEIC', type: 'image/heic', size: 1_000_000, width: 1200, height: 800}
// SHA-256("abc"), independent known raw CIDv1 test vector.
const hex = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
const cid = 'bafkreif2pall7dybz7vecqka3zo24irdwabwdi4wc55jznaq75q7eaavvu'
const server = 'https://space.test'
function harness() {
  const compressImage = mock<ArtworkStorage['fs']['compressImage']>(async (_, path, {type}) => ({path, type, width: 512, height: 512, size: 300}))
  const fs = {compressImage, mkdir: mock(async (_path: string) => {}), digest: mock(async (_path: string, _algorithm: string) => hex)}
  return {fs}
}
let network: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>
beforeEach(() => { network = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network')) })
afterEach(() => network.mockRestore())

test('inspected pick previews offline, with no filesystem work or savable original path', async () => {
  const storage = harness()
  expect(await readStageArtwork([[pick], 'cover', false, .5, .5], null, storage)).toEqual({preview: pick.path, path: '', error: ''})
  expect(storage.fs.mkdir).not.toHaveBeenCalled()
  expect(storage.fs.compressImage).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})

test('logo and cover apply the preview alignment in upright pixels; output paths do not overwrite one another', async () => {
  const storage = harness()
  storage.fs.mkdir.mockRejectedValue(Object.assign(new Error(), {code: 'EEXIST'}))
  for (const [field, x, y, crop, type, limit] of [
    ['logo', .25, 1, {x: 100, y: 0, width: 800, height: 800}, 'image/png', 512],
    ['cover', 0, 1, {x: 0, y: 500, width: 1200, height: 300}, 'image/jpeg', 1600],
  ] as const) {
    const staged = await readStageArtwork([[pick], field, true, x, y], null, storage)
    expect(staged).toEqual({preview: staged.path, path: expect.stringContaining(`/space-artwork/${field}-`), error: ''})
    expect(storage.fs.compressImage).toHaveBeenLastCalledWith(pick.path, staged.path, {crop, type, maxDimension: limit, maxBytes: 1024 * 1024})
    expect((await readStageArtwork([[pick], field, true, x, y], null, storage)).path).not.toBe(staged.path)
  }
  expect(network).not.toHaveBeenCalled()
})

test('favicon is encoded immediately without cropping or flattening alpha', async () => {
  const storage = harness()
  const staged = await readStageArtwork([[pick], 'favicon', false, .5, .5], null, storage)
  expect(staged.path).toMatch(/\/favicon-[\w-]+\.png$/)
  expect(storage.fs.compressImage).toHaveBeenCalledWith(pick.path, staged.path, {type: 'image/png', maxDimension: 512, maxBytes: 1024 * 1024})
  expect(network).not.toHaveBeenCalled()
})

test('non-images, missing dimensions, oversized inputs and paths outside picker copies fail before decode', async () => {
  const storage = harness()
  for (const patch of [{width: null}, {height: NaN}, {width: 1_000_000}, {size: 67_108_865}, {type: 'video/mp4'},
    {path: 'doc:/1/file.jpg'}, {path: 'app:/tmp/picked/../private.png'}]) {
    expect((await readStageArtwork([[{...pick, ...patch}], 'cover', true, .5, .5], null, storage)).error).not.toBe('')
  }
  expect((await readStageArtwork([[pick], 'cover', true, Infinity, .5], null, storage)).path).toBe('')
  expect(storage.fs.compressImage).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})

test('native decode failure cannot produce an uploadable path', async () => {
  const storage = harness()
  storage.fs.compressImage.mockRejectedValue(new Error('undecodable'))
  expect(await readStageArtwork([[pick], 'logo', true, .5, .5], null, storage)).toEqual({path: '', preview: '', error: 'undecodable'})
  expect(network).not.toHaveBeenCalled()
})

test('only Save sends the encoded file, addressed by its raw SHA-256 CID; failed saves are retryable', async () => {
  const storage = harness()
  const {path} = await readStageArtwork([[pick], 'cover', true, .5, .5], null, storage)
  expect(network).not.toHaveBeenCalled()
  network.mockResolvedValueOnce(new Response('', {status: 413})).mockResolvedValueOnce(new Response('', {status: 200}))
  await expect(resolveArtworkForSave(storage, server, 'cover', path)).rejects.toThrow(/413/)
  expect(await resolveArtworkForSave(storage, server + '/', 'cover', path)).toBe(`ipfs://${cid}`)
  expect(storage.fs.digest).toHaveBeenCalledWith(path, 'SHA-256')
  expect(network.mock.calls[0]).toEqual(network.mock.calls[1])
  expect(network).toHaveBeenCalledWith(`${server}/ipfs/${cid}`, {
    method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, exactBodyFrom: path, exactTimeout: 15000, redirect: 'error',
  })
})

test('removal and existing refs need no I/O; originals, wrong-field paths and external URLs cannot be sent', async () => {
  const storage = harness()
  for (const value of ['', `ipfs://${cid}`]) expect(await resolveArtworkForSave(storage, server, 'cover', value)).toBe(value)
  const {path} = await readStageArtwork([[pick], 'favicon', false, 0, 0], null, storage)
  for (const value of [pick.path, path, 'ipfs://not-a-cid', server + '/photo.jpg', 'app:/data/keys']) {
    await expect(resolveArtworkForSave(storage, server, 'cover', value)).rejects.toThrow()
  }
  expect(storage.fs.digest).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
