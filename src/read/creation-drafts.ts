import {z} from 'zod'
import {childDestination, childAddress} from './create-document'

const account = z.string().regex(/^z[1-9A-HJ-NP-Za-km-z]+$/)
const draftSchema = z.object({
  id: z.string().min(1),
  signer: account,
  server: z.url({protocol: /^https?$/}),
  parent: z.object({account, path: z.array(z.string().regex(/^[^/]+$/))}),
  kind: z.enum(['document', 'collection']),
  title: z.string(),
  summary: z.string(),
  // Durable app-local media references, not transient picker URIs.
  icon: z.string().nullable(),
  cover: z.string().nullable(),
  manualSegment: z.string().nullable(),
  updatedAtMs: z.number().int().nonnegative(),
})

export type CreationDraft = z.infer<typeof draftSchema>
export type DraftFiles = {
  readFile(path: string): Promise<ArrayBuffer | Uint8Array>
  atomicWriteFile(path: string, data: Uint8Array): Promise<void>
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
  account.parse(signer)
  const rows = await readRows(fs)
  const items = []
  let incomplete = false
  for (const row of rows) {
    if (row && typeof row === 'object' && 'signer' in row && row.signer !== signer) continue
    const parsed = draftSchema.safeParse(row)
    if (!parsed.success) {
      incomplete = true
      continue
    }
    const draft = parsed.data
    const target = childDestination(draft.parent, draft.title, draft.manualSegment)
    items.push({draft, title: draft.title.trim() || 'Untitled document', address: target ? childAddress(target) : ''})
  }
  items.sort((a, b) => b.draft.updatedAtMs - a.draft.updatedAtMs)
  return {items, incomplete}
}

// Atomic replacement prevents torn files; serialize read/modify/write to prevent lost rows.
let writes: Promise<void> = Promise.resolve()
function edit(fs: DraftFiles, signer: string, id: string, draft?: CreationDraft) {
  const operation = writes.then(async () => {
    const rows = await readRows(fs)
    const kept = rows.filter((row) => !(row && typeof row === 'object' && 'signer' in row && row.signer === signer &&
      'id' in row && row.id === id))
    if (draft) kept.push(draft)
    if (draft || kept.length !== rows.length) {
      await fs.atomicWriteFile(CREATION_DRAFT_FILE, new TextEncoder().encode(JSON.stringify(kept)))
    }
  })
  writes = operation.catch(() => {})
  return operation
}

export function keepCreationDraft(fs: DraftFiles, signer: string, draft: CreationDraft) {
  account.parse(signer)
  const validated = draftSchema.parse(draft)
  if (validated.signer !== signer) throw new Error('This draft belongs to another identity.')
  return edit(fs, signer, validated.id, validated)
}

export function discardCreationDraft(fs: DraftFiles, signer: string, id: string) {
  account.parse(signer)
  return edit(fs, signer, id)
}
