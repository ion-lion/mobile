import {expect, test} from 'bun:test'
import {keepCreationImage, uploadCreationImage} from '../creation-images'

const path = 'app:/tmp/picked/fixture.png'
const image = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 2, 1, 0)
const cid = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
function fixture(bytes = image, size = bytes.length) {
  const writes = new Map<string, Uint8Array>()
  return {writes, fs: {stat: async () => ({size}), readFile: async () => bytes,
    atomicWriteFile: async (path: string, data: Uint8Array) => { writes.set(path, data) }}}
}

test('keeps image bytes in app data, not under the picker temporary path', async () => {
  const {fs, writes} = fixture()
  const saved = await keepCreationImage(fs, path, 'draft|1', 'icon')
  expect(saved).toBe('app:/data/creation-images/draft%7C1-icon')
  expect(writes.get(saved!)).toEqual(image)
  expect(await keepCreationImage(fs, '', 'draft|1', 'cover')).toBeNull()
})

test('publishes exactly the chosen bytes in a multipart Seed upload', async () => {
  const {fs} = fixture()
  const url = await uploadCreationImage(fs, 'http://127.0.0.1:4790', path, async (url, init) => {
    expect(url).toBe('http://127.0.0.1:4790/ipfs/file-upload')
    expect(init.redirect).toBe('error')
    const data = await new Response(init.body, {headers: init.headers}).formData()
    const file = data.get('file') as File
    expect(file.type).toBe('image/png')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(image)
    return new Response(cid, {status: 201})
  })
  expect(url).toBe(`ipfs://${cid}`)
})

test('rejects unrecognized, oversized and out-of-scope files before contacting a server', async () => {
  const post = async () => { throw new Error('unexpected upload') }
  await expect(uploadCreationImage(fixture(Uint8Array.of(1, 2, 3)).fs, 'https://example.org', path, post)).rejects.toThrow('Choose a JPEG')
  await expect(uploadCreationImage(fixture(image, 9 * 1024 * 1024).fs, 'https://example.org', path, post)).rejects.toThrow('smaller than 8 MB')
  await expect(uploadCreationImage(fixture().fs, 'https://example.org', 'app:/data/private-key', post)).rejects.toThrow('Choose the image again')
})
