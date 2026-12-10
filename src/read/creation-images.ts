import {CID} from 'multiformats/cid'

const MAX_IMAGE = 8 * 1024 * 1024
export const CREATION_IMAGE_DIR = 'app:/data/creation-images'

type Files = {
  readFile(path: string): Promise<ArrayBuffer | Uint8Array>
  stat(path: string): Promise<{size: number}>
  mkdir(path: string): Promise<void>
  atomicWriteFile(path: string, bytes: Uint8Array): Promise<void>
}

export function isRetainedCreationImage(path: string) {
  return /^app:\/data\/creation-images\/[\w.%-]+$/.test(path) && !path.endsWith('/..') && !path.endsWith('/.')
}

type Post = (url: string, init: RequestInit & {exactTimeout: number}) => Promise<Response>

async function imageBytes(fs: Files, path: string) {
  if (!/^app:\/(?:tmp\/picked|data\/creation-images)\/[\w./%-]+$/.test(path) || path.split('/').includes('..')) {
    throw new Error('Choose the image again.')
  }
  if ((await fs.stat(path)).size > MAX_IMAGE) throw new Error('Choose an image smaller than 8 MB.')
  const bytes = new Uint8Array(await fs.readFile(path))
  if (bytes.length > MAX_IMAGE) throw new Error('Choose an image smaller than 8 MB.')
  let extension = ''
  const starts = (magic: number[], offset = 0) => magic.every((byte, index) => bytes[offset + index] === byte)
  if (starts([137, 80, 78, 71, 13, 10, 26, 10])) extension = 'png'
  else if (starts([255, 216, 255])) extension = 'jpeg'
  else if (starts([71, 73, 70, 56]) && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) extension = 'gif'
  else if (starts([82, 73, 70, 70]) && starts([87, 69, 66, 80], 8)) extension = 'webp'
  if (!extension) throw new Error('Choose a JPEG, PNG, GIF or WebP image.')
  return {bytes, extension}
}

// Keep is local-only. Copy out of the picker’s temporary directory before committing the draft row.
export async function keepCreationImage(fs: Files, path: string, id: string, field: 'icon' | 'cover') {
  if (!path) return null
  if (isRetainedCreationImage(path)) return path
  const {bytes} = await imageBytes(fs, path)
  await fs.mkdir(CREATION_IMAGE_DIR)
  const destination = `${CREATION_IMAGE_DIR}/${encodeURIComponent(id)}-${field}-${crypto.randomUUID()}`
  await fs.atomicWriteFile(destination, bytes)
  return destination
}

export async function uploadCreationImage(fs: Files, server: string, path: string, post: Post = fetch) {
  if (!path) return null
  const {bytes, extension} = await imageBytes(fs, path)
  const origin = new URL(server)
  if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== server) throw new Error('Invalid image upload server.')
  // Exact's native fetch sends raw bytes; the Seed daemon expects one multipart part.
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')
  const boundary = `seed-mobile-${token}`
  const encoder = new TextEncoder()
  const head = encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="image.${extension}"\r\nContent-Type: image/${extension}\r\n\r\n`)
  const end = encoder.encode(`\r\n--${boundary}--\r\n`)
  const body = new Uint8Array(head.length + bytes.length + end.length)
  body.set(head)
  body.set(bytes, head.length)
  body.set(end, head.length + bytes.length)
  const reply = await post(`${origin.origin}/ipfs/file-upload`, {
    method: 'POST', redirect: 'error', exactTimeout: 15000,
    headers: {'Content-Type': `multipart/form-data; boundary=${boundary}`}, body,
  })
  if (!reply.ok) throw new Error(`Could not upload the image (HTTP ${reply.status}).`)
  try { return `ipfs://${CID.parse((await reply.text()).trim())}` }
  catch { throw new Error('The server did not confirm the image upload.') }
}
