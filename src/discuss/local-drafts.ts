/** Device-only, identity-scoped comment drafts. Never sync this file or put its text in a route. */
export const COMMENT_DRAFT_FILE = 'app:/data/comment-drafts-v1.json'

/** Exact storage.fs surface (also easy to supply in a test). */
export type CommentDraftFs = {
  readFile(path: string): Promise<ArrayBuffer | Uint8Array>
  atomicWriteFile(path: string, data: Uint8Array): Promise<void>
}

export type CommentDraft = {
  /** The compose route's canonical account/path ref, without hm://, version or selector. */
  target: string
  title: string
  server: string
  text: string
  updatedAtMs: number
  revision: string
}
export type CommentDraftInput = Omit<CommentDraft, 'revision'>
export type CommentDraftList = {owner: string; items: CommentDraft[]; incomplete: boolean}

type Row = CommentDraft & {owner: string}
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', {fatal: true})
let chain: Promise<unknown> = Promise.resolve()

/** Serialize every operation, including across different Exact fs wrappers and after a failure. */
function queued<T>(operation: () => Promise<T>): Promise<T> {
  const result = chain.then(operation)
  chain = result.catch(() => {})
  return result
}

function validTarget(target: string): boolean {
  return /^(?:z[1-9A-HJ-NP-Za-km-z]+)(?:\/(?!\.|\.\.|:)[^/?#%\s]+)*$/.test(target)
}
function validOwner(owner: string): boolean {
  return /^z[1-9A-HJ-NP-Za-km-z]+$/.test(owner)
}
function validRow(value: unknown): value is Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Partial<Row>
  return typeof row.owner === 'string' && validOwner(row.owner) &&
    typeof row.target === 'string' && validTarget(row.target) &&
    typeof row.title === 'string' && typeof row.server === 'string' &&
    typeof row.text === 'string' && typeof row.updatedAtMs === 'number' &&
    Number.isFinite(row.updatedAtMs) && row.updatedAtMs >= 0 &&
    typeof row.revision === 'string' && row.revision.length > 0
}
function checkKey(owner: string, target?: string): void {
  if (!validOwner(owner) || (target !== undefined && !validTarget(target)))
    throw new Error('Invalid comment draft identity or target')
}

async function readRows(fs: CommentDraftFs): Promise<unknown[]> {
  let bytes: ArrayBuffer | Uint8Array
  try {
    bytes = await fs.readFile(COMMENT_DRAFT_FILE)
  } catch (error) {
    if ((error as {code?: string}).code === 'ENOENT') return []
    throw error
  }
  const rows: unknown = JSON.parse(decoder.decode(bytes))
  if (!Array.isArray(rows)) throw new Error('Invalid comment drafts file')
  return rows
}
function visible(rows: unknown[], owner: string): CommentDraftList {
  const items: CommentDraft[] = []
  const seen = new Set<string>()
  let incomplete = false
  for (const row of rows) {
    if (!validRow(row)) {
      incomplete = true
      continue
    }
    if (row.owner !== owner) continue
    if (seen.has(row.target)) {
      incomplete = true
      continue
    }
    seen.add(row.target)
    items.push({target: row.target, title: row.title, server: row.server, text: row.text,
      updatedAtMs: row.updatedAtMs, revision: row.revision})
  }
  items.sort((a, b) => b.updatedAtMs - a.updatedAtMs || (a.target < b.target ? -1 : a.target > b.target ? 1 : 0))
  return {owner, items, incomplete}
}

/** Read failures produce a partial-failure state, never an apparently complete empty list. */
export function listCommentDrafts(fs: CommentDraftFs, owner: string): Promise<CommentDraftList> {
  checkKey(owner)
  return queued(async () => {
    try {
      return visible(await readRows(fs), owner)
    } catch {
      return {owner, items: [], incomplete: true}
    }
  })
}

/** Unlike list, get rejects a failed read: null means that the draft really is absent. */
export function getCommentDraft(fs: CommentDraftFs, owner: string, target: string): Promise<CommentDraft | null> {
  checkKey(owner, target)
  return queued(async () => visible(await readRows(fs), owner).items.find((item) => item.target === target) ?? null)
}

function newRevision(updatedAtMs: number): string {
  const entropy = crypto.getRandomValues(new Uint32Array(4))
  return `${updatedAtMs.toString(36)}-${Array.from(entropy, (part) => part.toString(36)).join("-")}`
}

/** Failed reads/writes never replace the file with an empty list. Unknown individual rows survive writes. */
export function saveCommentDraft(fs: CommentDraftFs, owner: string, input: CommentDraftInput): Promise<CommentDraft> {
  checkKey(owner, input.target)
  if (typeof input.title !== 'string' || typeof input.server !== 'string' ||
    typeof input.text !== 'string' || !Number.isFinite(input.updatedAtMs) || input.updatedAtMs < 0)
    throw new Error('Invalid comment draft')
  // Snapshot at invocation: a compose field may mutate again before its queued write begins.
  const {target, title, server, text, updatedAtMs} = input
  return queued(async () => {
    const rows = await readRows(fs)
    const draft: CommentDraft = {target, title, server, text, updatedAtMs, revision: newRevision(updatedAtMs)}
    const next = rows.filter((row) => !(validRow(row) && row.owner === owner && row.target === target))
    if (text.trim()) next.push({...draft, owner})
    if (text.trim() || next.length !== rows.length) {
      await fs.atomicWriteFile(COMMENT_DRAFT_FILE, encoder.encode(JSON.stringify(next)))
    }
    return draft
  })
}

/** Only remove the revision the user confirmed. Missing already counts as removed. */
export function discardCommentDraft(
  fs: CommentDraftFs, owner: string, target: string, expectedRevision: string,
): Promise<'removed' | 'changed'> {
  checkKey(owner, target)
  return queued(async () => {
    const rows = await readRows(fs)
    const current = rows.find((row) => validRow(row) && row.owner === owner && row.target === target) as Row | undefined
    if (!current) return 'removed'
    if (current.revision !== expectedRevision) return 'changed'
    await fs.atomicWriteFile(COMMENT_DRAFT_FILE, encoder.encode(JSON.stringify(rows.filter((row) =>
      !(validRow(row) && row.owner === owner && row.target === target)))))
    return 'removed'
  })
}
