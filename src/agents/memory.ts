import type {SeedAddress} from '../read/address'

export type MemoryTarget = {kind: 'directory' | 'file'; path: string}
export type MemoryEntry = {path: string; type: 'dir' | 'file'; size: number; updatedAt: number; mimeType?: string}
export type MemoryFile = Omit<MemoryEntry, 'type'> &
  ({encoding: 'utf8'; content: string} | {encoding: 'binary'; data: Uint8Array})

/** Paths are already decoded. Never decode a wire path (a literal `%2F` is a valid filename). */
export function memoryTarget(kind: MemoryTarget['kind'], path: string): MemoryTarget | null {
  if (path === '') return kind === 'directory' ? {kind, path} : null
  const segments = path.split('/')
  if (
    /[\\\x00-\x1f\x7f]/.test(path) ||
    segments.length > 16 ||
    new TextEncoder().encode(path).byteLength > 512 ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) return null
  return {kind, path}
}

/** Desktop's `/:memory?file=…` keeps the file path in one query field, not the document path.
 * This is only a view decoder. The caller must first resolve and verify the signed agent document.
 */
export function memoryTargetFromAddress(address: SeedAddress): MemoryTarget | null {
  if (address.kind !== 'seed' || address.target.kind !== 'view' ||
      address.target.view.name !== 'memory' || address.target.view.placement !== 'path' ||
      address.target.view.args.length) return null
  const files = address.query.filter(({key}) => key === 'file')
  if (!files.length) return memoryTarget('directory', '')
  return files.length === 1 && files[0]!.value !== null ? memoryTarget('file', files[0]!.value) : null
}

type Action = {_: 'ListAgentMemoryDir' | 'ReadAgentMemoryFile'; agentId: string; path?: string}
type Request = (action: Action) => Promise<unknown>
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid memory response.')
  return value as Record<string, unknown>
}

function metadata(raw: Record<string, unknown>): Omit<MemoryEntry, 'type'> {
  const {path, size, updatedAt, mimeType} = raw
  if (typeof path !== 'string' || !memoryTarget('file', path) ||
      typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 ||
      typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) ||
      (mimeType !== undefined && typeof mimeType !== 'string')) throw new Error('Invalid memory metadata.')
  return {path, size, updatedAt, mimeType}
}

/** Bind the transport to the current server and signing identity at the call site. Validate the
 * response against the exact requested agent and path before handing private content to the view.
 */
export async function readMemoryDirectory(request: Request, agentId: string, path: string): Promise<MemoryEntry[]> {
  if (!agentId || !memoryTarget('directory', path)) throw new Error('Invalid memory directory.')
  const reply = record(await request({_: 'ListAgentMemoryDir', agentId, ...(path ? {path} : {})}))
  if (reply._ !== 'ListAgentMemoryDirResponse' || reply.agentId !== agentId || reply.path !== path ||
      !Array.isArray(reply.entries)) throw new Error('Unexpected memory directory response.')
  const seen = new Set<string>()
  return reply.entries.map((raw) => {
    const entry = record(raw)
    const info = metadata(entry)
    const {type} = entry
    if ((type !== 'dir' && type !== 'file') || info.path.slice(0, Math.max(0, info.path.lastIndexOf('/'))) !== path ||
        seen.has(info.path)) throw new Error('Unexpected memory entry.')
    seen.add(info.path)
    return {...info, type}
  })
}

export async function readMemoryFile(request: Request, agentId: string, path: string): Promise<MemoryFile> {
  if (!agentId || !memoryTarget('file', path)) throw new Error('Invalid memory file.')
  const reply = record(await request({_: 'ReadAgentMemoryFile', agentId, path}))
  if (reply._ !== 'ReadAgentMemoryFileResponse' || reply.agentId !== agentId) throw new Error('Unexpected memory file response.')
  const raw = record(reply.file)
  const info = metadata(raw)
  if (info.path !== path) throw new Error('Unexpected memory file path.')
  if (raw.encoding === 'utf8' && typeof raw.content === 'string') return {...info, encoding: 'utf8', content: raw.content}
  if (raw.encoding === 'binary' && raw.data instanceof Uint8Array && raw.data.byteLength === info.size)
    return {...info, encoding: 'binary', data: raw.data}
  throw new Error('Invalid memory file encoding.')
}
