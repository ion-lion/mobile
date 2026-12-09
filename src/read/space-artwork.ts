import {CID} from 'multiformats/cid'
import * as raw from 'multiformats/codecs/raw'
import * as Digest from 'multiformats/hashes/digest'

export type ArtworkField = 'logo' | 'cover' | 'favicon'
type ImageType = 'image/png' | 'image/jpeg'
type Crop = {x: number; y: number; width: number; height: number}
type EncodeOptions = {maxDimension: number; maxBytes: number; type: ImageType; crop?: Crop}
type Encoded = {path: string; type: string; size: number; width: number; height: number}
// Structural subsets of Exact's Storage and built-in Picked record, so Bun tests need no host.
export interface ArtworkStorage {
  fs: {
    mkdir(path: string): Promise<void>
    compressImage(from: string, to: string, options: EncodeOptions): Promise<Encoded>
    digest(path: string, algorithm: 'SHA-256'): Promise<string>
  }
}
type Picked = {path: string; type: string; size: number; width?: number | null; height?: number | null}
export type ArtworkArgs = [files: Picked[], field: string, apply: boolean, x: number, y: number]
export type ArtworkReply = {preview: string; path: string; error: string}

// The Apple host empties picked/ when configuring storage on launch. Keep the encoded
// copies there too, but never accept one of these outputs as a new picker input.
const directory = 'app:/tmp/picked/space-artwork'
const pickedPath = /^app:\/tmp\/picked\/[\w-]+\.[a-z0-9]{1,8}$/
const stagedPath = /^app:\/tmp\/picked\/space-artwork\/(logo|cover|favicon)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(png|jpg)$/
const maxInput = 64 * 1024 * 1024 // Native codec limits, in bytes and upright pixels respectively.
const maxBlock = 1024 * 1024 // One transferable raw UnixFS leaf; no JS read/base64/multipart.
const positiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0

function cropRect(w: number, h: number, aspect: number, x: number, y: number): Crop {
  if (![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error('Invalid crop position.')
  const height = Math.min(h, Math.floor(w / aspect))
  if (!height) throw new Error('This image is too narrow to crop.')
  const width = height * aspect
  return {x: Math.round((w - width) * x), y: Math.round((h - height) * y), width, height}
}

/** Mutation source. Previewing/cropping is local, including when the origin is offline. */
export async function readStageArtwork(
  [files, field, apply, x, y]: ArtworkArgs, _store: unknown, {fs}: ArtworkStorage,
): Promise<ArtworkReply> {
  try {
    if (field !== 'logo' && field !== 'cover' && field !== 'favicon') throw new Error('Unknown artwork field.')
    const f = files[0]
    if (files.length !== 1 || !f || !pickedPath.test(f.path) || !f.type.startsWith('image/')) {
      throw new Error('Choose one image from Photos or Files.')
    }
    // Exact's picker has already inspected the header; these are orientation-correct pixels.
    if (!positiveInt(f.width) || !positiveInt(f.height) || !positiveInt(f.size)) throw new Error('Cannot inspect this image.')
    if (f.width * f.height > maxInput || f.size > maxInput) throw new Error('This image is too large.')
    const crop = field === 'favicon' ? undefined : cropRect(f.width, f.height, field === 'cover' ? 4 : 1, x, y)
    if (crop && !apply) return {preview: f.path, path: '', error: ''}

    const type = field === 'cover' ? 'image/jpeg' : 'image/png' // Preserve alpha in marks.
    const maxDimension = field === 'cover' ? 1600 : 512
    const path = `${directory}/${field}-${crypto.randomUUID()}.${type === 'image/jpeg' ? 'jpg' : 'png'}`
    try {
      await fs.mkdir(directory)
    } catch (e) {
      if ((e as {code?: string})?.code !== 'EEXIST') throw e
    }
    const image = await fs.compressImage(f.path, path, {type, maxDimension, maxBytes: maxBlock, ...(crop && {crop})})
    if (image.path !== path || image.type !== type || !positiveInt(image.size) || image.size > maxBlock) {
      throw new Error('The image was not staged.')
    }
    return {preview: path, path, error: ''}
  } catch (e) {
    return {preview: '', path: '', error: e instanceof Error ? e.message : 'Cannot process this image.'}
  }
}

/** Call ONLY inside the authorized save mutation, for changed artwork fields. Keep the
 * local draft on failure. Identical retries address the same block; metadata remains the
 * caller's separately signed write. Never feed an arbitrary document value to exactBodyFrom. */
export async function resolveArtworkForSave(
  {fs}: ArtworkStorage, server: string, field: ArtworkField, value: string,
): Promise<string> {
  if (value === '') return '' // Removed, not an upload.
  if (value.startsWith('ipfs://')) {
    CID.parse(value.slice(7))
    return value
  }
  const match = stagedPath.exec(value)
  if (!match || match[1] !== field || match[2] !== (field === 'cover' ? 'jpg' : 'png')) {
    throw new Error(`Choose a staged image for the ${field}.`)
  }
  const origin = new URL(server)
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash) throw new Error('Invalid space server origin.')
  const hex = await fs.digest(value, 'SHA-256')
  if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error('Cannot hash the staged artwork.')
  const hash = Uint8Array.from(hex.match(/../g)!, byte => parseInt(byte, 16))
  const cid = CID.createV1(raw.code, Digest.create(0x12, hash)).toString()
  // Seed's PutBlob verifies the CID against the request bytes; unlike file-upload, this
  // route takes a raw body and returns no CID in the response. Disable cross-origin replay.
  const response = await fetch(`${origin.origin}/ipfs/${cid}`, {
    method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, redirect: 'error',
    exactBodyFrom: value, exactTimeout: 15000,
  } as RequestInit)
  if (!response.ok) throw new Error(`Artwork upload failed (${response.status}).`)
  return `ipfs://${cid}`
}
