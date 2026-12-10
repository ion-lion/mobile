import {isRetainedCreationImage, keepCreationImage} from './creation-images'
import {childDestination, childAddress} from './create-document'

export type CreationDraft = {
  id: string
  signer: string
  server: string
  parent: {account: string; path: string[]}
  kind: 'document' | 'collection'
  title: string
  summary: string
  // Durable app-local media references, not transient picker URIs.
  icon: string | null
  cover: string | null
  manualSegment: string | null
  updatedAtMs: number
}

const isAccount = (value: unknown): value is string => typeof value === 'string' && /^z[1-9A-HJ-NP-Za-km-z]+$/.test(value)
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const nullableText = (value: unknown): value is string | null => value === null || typeof value === 'string'

// Exact must capture the runtime graph on every host; validators that generate JS at runtime cannot be included.
function parseDraft(row: unknown): CreationDraft | null {
  if (!record(row)) return null
  const {id, signer, server, parent, kind, title, summary, icon, cover, manualSegment, updatedAtMs} = row
  if (typeof id !== 'string' || !id || !isAccount(signer) || typeof server !== 'string' ||
      !record(parent) || !isAccount(parent.account) || !Array.isArray(parent.path) ||
      !parent.path.every((part): part is string => typeof part === 'string' && /^[^/]+$/.test(part)) ||
      (kind !== 'document' && kind !== 'collection') || typeof title !== 'string' || typeof summary !== 'string' ||
      !nullableText(icon) || !nullableText(cover) || !nullableText(manualSegment) ||
      typeof updatedAtMs !== 'number' || !Number.isSafeInteger(updatedAtMs) || updatedAtMs < 0) return null
  try {
    const {protocol} = new URL(server)
    if (protocol !== 'http:' && protocol !== 'https:') return null
  } catch { return null }
  return {id, signer, server, parent: {account: parent.account, path: parent.path}, kind, title, summary, icon, cover, manualSegment, updatedAtMs}
}

export type DraftFiles = {
  readFile(path: string): Promise<ArrayBuffer | Uint8Array>
  atomicWriteFile(path: string, data: Uint8Array): Promise<void>
  rm?(path: string): Promise<void>
}

export const CREATION_DRAFT_FILE = 'app:/data/creation-drafts-v1.json'

async function readRows(fs: DraftFiles): Promise<unknown[]> {
  let bytes: ArrayBuffer | Uint8Array
  try {
    bytes = await fs.readFile(CREATION_DRAFT_FILE)
  } catch (e) {
    if ((e as {code?: string})?.code === 'ENOENT') return []
    throw e
  }
  const rows: unknown = JSON.parse(new TextDecoder().decode(bytes))
  if (!Array.isArray(rows)) throw new Error('Could not read the drafts file.')
  return rows
}

/** Shared handoff for the US-DOC-08 identity list. The draft retains the original, unnormalized form. */
export async function listCreationDrafts(fs: DraftFiles, signer: string) {
  if (!isAccount(signer)) throw new Error('Invalid draft identity.')
  await writes
  const rows = await readRows(fs)
  const items = []
  let incomplete = false
  for (const row of rows) {
    if (row && typeof row === 'object' && 'signer' in row && row.signer !== signer) continue
    const draft = parseDraft(row)
    if (!draft) {
      incomplete = true
      continue
    }
    const target = childDestination(draft.parent, draft.title, draft.manualSegment)
    items.push({draft, title: draft.title.trim() || 'Untitled document', address: target ? childAddress(target) : ''})
  }
  items.sort((a, b) => b.draft.updatedAtMs - a.draft.updatedAtMs)
  return {items, incomplete}
}

async function removeImages(fs: DraftFiles, paths: Set<string>) {
  for (const path of paths) {
    // Never delete a picker file or any path outside this store's media directory.
    if (isRetainedCreationImage(path)) await fs.rm?.(path).catch(() => {})
  }
}

// Serialize the media staging and row update so a failed save cannot damage the previous draft.
let writes: Promise<void> = Promise.resolve()
function edit(fs: DraftFiles, signer: string, id: string, draft?: CreationDraft,
  retain?: (path: string, field: 'icon' | 'cover') => Promise<string | null>) {
  const operation = writes.then(async () => {
    const rows = await readRows(fs)
    const matches = (row: unknown) => record(row) && row.signer === signer && row.id === id
    const kept = rows.filter((row) => !matches(row))
    const images = (records: unknown[]) => new Set(records.flatMap((row) => record(row)
      ? [row.icon, row.cover].filter((path): path is string => typeof path === 'string') : []))
    const before = images(rows)
    const staged = new Set<string>()
    try {
      if (draft && retain) {
        const owned = images(rows.filter(matches))
        const stage = async (path: string | null, field: 'icon' | 'cover') => {
          if (!path) return null
          if (isRetainedCreationImage(path) && !owned.has(path)) throw new Error('Choose the image again.')
          const saved = await retain(path, field)
          if (saved && !before.has(saved)) staged.add(saved)
          return saved
        }
        draft = {...draft, icon: await stage(draft.icon, 'icon'), cover: await stage(draft.cover, 'cover')}
      }
      if (draft) kept.push(draft)
      if (draft || kept.length !== rows.length) {
        await fs.atomicWriteFile(CREATION_DRAFT_FILE, new TextEncoder().encode(JSON.stringify(kept)))
      }
    } catch (error) {
      await removeImages(fs, staged)
      throw error
    }
    for (const path of images(kept)) before.delete(path)
    await removeImages(fs, before)
  })
  writes = operation.catch(() => {})
  return operation
}

export function keepCreationDraft(fs: DraftFiles, signer: string, draft: CreationDraft) {
  return keepCreationDraftWith(fs, signer, draft)
}

export function keepCreationDraftWithImages(fs: DraftFiles & Parameters<typeof keepCreationImage>[0], signer: string, draft: CreationDraft) {
  return keepCreationDraftWith(fs, signer, draft, (path, field) => keepCreationImage(fs, path, draft.id, field))
}

function keepCreationDraftWith(fs: DraftFiles, signer: string, draft: CreationDraft,
  retain?: (path: string, field: 'icon' | 'cover') => Promise<string | null>) {
  if (!isAccount(signer)) throw new Error('Invalid draft identity.')
  const validated = parseDraft(draft)
  if (!validated) throw new Error('Invalid creation draft.')
  if (validated.signer !== signer) throw new Error('This draft belongs to another identity.')
  return edit(fs, signer, validated.id, validated, retain)
}

export function discardCreationDraft(fs: DraftFiles, signer: string, id: string) {
  if (!isAccount(signer)) throw new Error('Invalid draft identity.')
  return edit(fs, signer, id)
}
