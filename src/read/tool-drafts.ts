// Only definition edits belong here: never a run input, output, or config value.
export type ToolDefinitionEdits = {
  name?: string
  description?: string
  inputSchema?: Record<string, unknown> | null
  outputSchema?: Record<string, unknown> | null
  publicConfigSchema?: Record<string, unknown> | null
  privateConfigSchema?: Record<string, unknown> | null
  source?: string
}

export type ToolDraftView = {
  editor: string
  // Canonical, unversioned tool address, not a rendered URL or host container.
  tool: string
  canWrite: boolean
  pinned: boolean
}

type Scope = Pick<ToolDraftView, 'editor' | 'tool'>
type Draft = Scope & {baseVersion: string; edits: ToolDefinitionEdits}
type DraftFiles = {
  readFile(path: string): Promise<Uint8Array>
  atomicWriteFile(path: string, bytes: Uint8Array): Promise<void>
}

export const TOOL_DRAFTS_FILE = 'app:/data/tool-drafts-v1.json'
const textKeys = ['name', 'description', 'source'] as const
const schemaKeys = ['inputSchema', 'outputSchema', 'publicConfigSchema', 'privateConfigSchema'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function editsOnly(value: unknown): ToolDefinitionEdits {
  if (!isRecord(value)) throw new Error('Invalid tool draft edits')
  const edits: ToolDefinitionEdits = {}
  for (const key of textKeys) {
    const item = value[key]
    if (item === undefined) continue
    if (typeof item !== 'string') throw new Error('Invalid tool draft ' + key)
    edits[key] = item
  }
  for (const key of schemaKeys) {
    const item = value[key]
    if (item === undefined) continue
    if (item !== null && !isRecord(item)) throw new Error('Invalid tool draft ' + key)
    edits[key] = item
  }
  return edits
}

function isEligible(view: ToolDraftView): boolean {
  return view.canWrite && !view.pinned && !!view.editor && !!view.tool
}

function sameScope(record: Scope, key: Scope): boolean {
  return record.editor === key.editor && record.tool === key.tool
}

export function checkToolDraftBase(draft: Pick<Draft, 'baseVersion'>, latestVersion: string): 'current' | 'stale' | 'unknown' {
  if (!latestVersion) return 'unknown'
  // A version can have multiple heads; their order does not change the base.
  const heads = (s: string) => s.split('.').sort().join('.')
  return heads(draft.baseVersion) === heads(latestVersion) ? 'current' : 'stale'
}

async function readDrafts(files: DraftFiles): Promise<Draft[]> {
  let bytes: Uint8Array
  try {
    bytes = await files.readFile(TOOL_DRAFTS_FILE)
  } catch (error) {
    if ((error as {code?: string})?.code === 'ENOENT') return []
    throw error
  }
  const records: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
  if (!Array.isArray(records)) throw new Error('Invalid tool draft file')
  return records.map((row: unknown) => {
    if (
      !isRecord(row) || typeof row.editor !== 'string' || !row.editor || typeof row.tool !== 'string' || !row.tool ||
      typeof row.baseVersion !== 'string' || !row.baseVersion
    ) throw new Error('Invalid tool draft record')
    return {editor: row.editor, tool: row.tool, baseVersion: row.baseVersion, edits: editsOnly(row.edits)}
  })
}

// One instance per app runtime; serialize read/modify/write even across tools and identities.
export class ToolDraftStore {
  private tail: Promise<unknown> = Promise.resolve()

  private ordered<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work)
    this.tail = result.catch(() => {})
    return result
  }

  load(files: DraftFiles, view: ToolDraftView): Promise<Draft | null> {
    if (!isEligible(view)) return Promise.resolve(null)
    return this.ordered(async () => (await readDrafts(files)).find((row) => sameScope(row, view)) ?? null)
  }

  // Each save is a complete overlay; omitted fields leave the published base untouched.
  save(files: DraftFiles, view: ToolDraftView, baseVersion: string, edits: ToolDefinitionEdits): Promise<void> {
    if (!isEligible(view) || !baseVersion) return Promise.reject(new Error('Cannot edit this tool version'))
    const row = {editor: view.editor, tool: view.tool, baseVersion, edits: editsOnly(edits)}
    const snapshot = JSON.stringify(row)
    return this.ordered(async () => {
      const records = await readDrafts(files)
      const previous = records.find((candidate) => sameScope(candidate, row))
      if (previous && checkToolDraftBase(previous, row.baseVersion) !== 'current') {
        throw new Error('Cannot replace the base of an existing tool draft')
      }
      const rest = records.filter((candidate) => !sameScope(candidate, row)).map((item) => JSON.stringify(item))
      await files.atomicWriteFile(TOOL_DRAFTS_FILE, new TextEncoder().encode('[' + [...rest, snapshot].join(',') + ']'))
    })
  }

  discard(files: DraftFiles, view: ToolDraftView): Promise<void> {
    if (!isEligible(view)) return Promise.reject(new Error('Cannot edit this tool version'))
    return this.ordered(async () => {
      const records = await readDrafts(files)
      const rest = records.filter((row) => !sameScope(row, view))
      if (records.length === rest.length) return
      await files.atomicWriteFile(TOOL_DRAFTS_FILE, new TextEncoder().encode(JSON.stringify(rest)))
    })
  }
}
