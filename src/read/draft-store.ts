import {randomUUID} from '../crypto/primitives'
import type {loadDuplicateDraft} from './duplicate-draft'

export type DraftPayload = Awaited<ReturnType<typeof loadDuplicateDraft>>
export type DraftFileSystem = {
  mkdir(path: string): Promise<void>
  readFile(path: string): Promise<ArrayBuffer | Uint8Array>
  atomicWriteFile(path: string, bytes: Uint8Array): Promise<void>
}

const ROOT = 'app:/data/drafts'
const LOCAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function directory(account: string): string {
  if (typeof account !== 'string' || !account || /[^a-zA-Z0-9_-]/.test(account)) throw new Error('Invalid draft account.')
  // Preserve account case even on a case-insensitive filesystem.
  const key = Array.from(account, (char) => char.charCodeAt(0).toString(16)).join('')
  return `${ROOT}/${key}`
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}

function isPayload(value: unknown, account: string): value is DraftPayload {
  return record(value) && value.signer === account && value.kind === 'document' &&
    typeof value.server === 'string' && !!value.server && typeof value.title === 'string' &&
    record(value.parent) && typeof value.parent.account === 'string' && !!value.parent.account &&
    Array.isArray(value.parent.path) && value.parent.path.every((part) => typeof part === 'string' && !!part) &&
    record(value.metadata) && Array.isArray(value.content) &&
    (value.visibility === 'PRIVATE' || value.visibility === 'PUBLIC')
}

// The read API can decode values JSON would drop or coerce. Tag arrays too so user data
// cannot collide with a tag, and retain the shared references in decoded content/metadata.
function pack(value: unknown, seen = new Map<object, number>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (value === undefined) return ['undefined']
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return ['number', '-0']
    return Number.isFinite(value) ? value : ['number', String(value)]
  }
  if (typeof value === 'bigint') return ['bigint', String(value)]
  if (typeof value === 'object') {
    const ref = seen.get(value)
    if (ref !== undefined) return ['ref', ref]
    seen.set(value, seen.size)
    if (value instanceof Date) return ['date', value.toISOString()]
    if (value instanceof Uint8Array) return ['bytes', Array.from(value)]
    if (Array.isArray(value)) return ['array', value.map((item) => pack(item, seen))]
    if (record(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pack(v, seen)]))
  }
  throw new Error('Unsupported draft value.')
}

function unpack(value: unknown, seen: object[] = []): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))) return value
  if (record(value)) {
    const result = {}
    seen.push(result)
    for (const [key, item] of Object.entries(value)) {
      Object.defineProperty(result, key, {value: unpack(item, seen), enumerable: true, writable: true, configurable: true})
    }
    return result
  }
  if (Array.isArray(value)) {
    const [tag, data] = value
    if (tag === 'undefined' && value.length === 1) return undefined
    if (value.length === 2) {
      if (tag === 'ref' && Number.isInteger(data) && data >= 0 && data < seen.length) return seen[data]
      if (tag === 'number' && ['-0', 'NaN', 'Infinity', '-Infinity'].includes(data)) return Number(data)
      if (tag === 'bigint' && typeof data === 'string' && /^-?\d+$/.test(data)) return BigInt(data)
      if (tag === 'array' && Array.isArray(data)) {
        const result: unknown[] = []
        seen.push(result)
        for (const item of data) result.push(unpack(item, seen))
        return result
      }
      if (tag === 'date' && typeof data === 'string') {
        const result = new Date(data)
        if (Number.isFinite(result.getTime())) {
          seen.push(result)
          return result
        }
      }
      if (tag === 'bytes' && Array.isArray(data) && data.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        const result = new Uint8Array(data)
        seen.push(result)
        return result
      }
    }
  }
  throw new Error('Invalid draft value.')
}

async function ensureDirectory(fs: DraftFileSystem, path: string): Promise<void> {
  try {
    await fs.mkdir(path)
  } catch (error) {
    if ((error as {code?: string} | null)?.code !== 'EEXIST') throw error
  }
}

/** Save an unpublished local draft. The ID is usable only with its saving account. */
export async function saveDraft(fs: DraftFileSystem, account: string, payload: DraftPayload): Promise<string> {
  const dir = directory(account)
  if (!isPayload(payload, account)) throw new Error('Invalid draft payload for this account.')
  const id = randomUUID()
  const bytes = new TextEncoder().encode(JSON.stringify({version: 1, id, payload: pack(payload)}))
  await ensureDirectory(fs, ROOT)
  await ensureDirectory(fs, dir)
  await fs.atomicWriteFile(`${dir}/${id}.json`, bytes)
  return id
}

/** Reopen an unpublished draft; missing files and filesystem errors propagate. */
export async function readDraft(fs: DraftFileSystem, account: string, id: string): Promise<DraftPayload> {
  const dir = directory(account)
  if (typeof id !== 'string' || id.length !== 36 || !LOCAL_ID.test(id)) throw new Error('Invalid local draft ID.')
  const bytes = await fs.readFile(`${dir}/${id}.json`)
  try {
    const saved: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
    if (record(saved) && saved.version === 1 && saved.id === id) {
      const payload = unpack(saved.payload)
      if (isPayload(payload, account)) return payload
    }
  } catch {
    // Do not expose private payload contents through an underlying parse error.
  }
  throw new Error('Invalid saved draft.')
}
