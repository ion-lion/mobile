import {MAX_IMPORT_ENTRIES, prepareImportFiles, type SelectedImportFile} from './import-files'
import type {ImportCandidate} from './import-plan'
import {importWxr, MAX_WXR_IMPORT_BYTES, type WxrImportResult} from './import-wxr'

const documentName = /\.(md|markdown|mdown|mkd|mkdn|tex|latex)$/i
const maxDepth = 8

type PickedKind = 'file' | 'folder' | 'wxr'
type PickedStat = {isFile: boolean; isDirectory: boolean; size: number}
/** Exact only opens paths under a handle minted by the user's picker. */
export type PickedImportFiles = {
  stat(path: string): Promise<PickedStat>
  readdir(path: string): Promise<string[]>
  readFile(path: string): Promise<ArrayBuffer>
}
export type PickedImport = {
  source: PickedKind
  sourceName: string
  candidates: ImportCandidate[]
  skipped: number
  wordpress?: Pick<WxrImportResult, 'site' | 'counts'>
}

function usableName(name: string) {
  return !!name && name !== '.' && name !== '..' && !/[/\\\p{Cc}\p{Surrogate}]/u.test(name) && name.length <= 255
}

function pathFromFilename(name: string) {
  return name.replace(documentName, '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, 80).replace(/[-_]+$/, '') || 'document'
}

async function readBounded(fs: PickedImportFiles, path: string, limit: number) {
  const stat = await fs.stat(path)
  if (!stat.isFile || !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > limit)
    throw new Error('The selected file is not readable within the import size limit.')
  // The host also caps readFile; check again in case the file grew after stat.
  const bytes = await fs.readFile(path)
  if (bytes.byteLength > limit) throw new Error('The selected file exceeds the import size limit.')
  return new TextDecoder('utf-8', {fatal: true}).decode(bytes)
}

/** Prepare one picker result, without publishing or retaining the handles. */
export async function preparePickedImport(fs: PickedImportFiles, kind: PickedKind, handle: string): Promise<PickedImport> {
  const match = /^doc:\/[0-9]+\/([^/]+)$/u.exec(handle)
  const name = match?.[1]
  if (!name || !usableName(name)) throw new Error('Choose a file or folder in Files first.')
  const root = await fs.stat(handle)
  if (kind === 'folder' ? !root.isDirectory : !root.isFile) throw new Error('The selected item is not the requested kind.')
  if (kind === 'wxr') {
    const {site, counts, documents} = importWxr(await readBounded(fs, handle, MAX_WXR_IMPORT_BYTES))
    return {source: kind, sourceName: name, candidates: documents, skipped: counts.posts + counts.pages - documents.length, wordpress: {site, counts}}
  }
  const selected = (path: string, name: string, sizeBytes: number): SelectedImportFile => ({
    name, sizeBytes, readText: (limit) => readBounded(fs, path, limit),
  })
  const entries: SelectedImportFile[] = []
  let visited = 0
  let ignored = 0
  async function walk(path: string, depth: number): Promise<void> {
    const names = await fs.readdir(path)
    visited += names.length
    if (visited > MAX_IMPORT_ENTRIES || depth > maxDepth) throw new Error('The selected folder has too many entries or levels.')
    for (const child of [...names].sort()) {
      if (!usableName(child)) { ignored++; continue }
      const childPath = `${path}/${child}`
      const stat = await fs.stat(childPath)
      if (stat.isDirectory) await walk(childPath, depth + 1)
      else if (stat.isFile && documentName.test(child)) entries.push(selected(childPath, child, stat.size))
      else ignored++
    }
  }
  if (kind === 'folder') await walk(handle, 0)
  const result = await prepareImportFiles(kind === 'file'
    ? {kind, file: selected(handle, name, root.size)}
    : {kind, entries})
  if (result.message) throw new Error(kind === 'folder' ? 'No documents found inside the selected directory.' : result.message)
  const candidates = result.documents.map(({title, blocks, filename, warnings}) => ({title, blocks, path: [pathFromFilename(filename)], warnings}))
  return {source: kind, sourceName: name, candidates, skipped: ignored + result.skipped}
}
