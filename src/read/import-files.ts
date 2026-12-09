import {importLatex, type LatexImportResult} from './import-latex'
import {importMarkdown, MAX_MARKDOWN_IMPORT_BYTES} from './import-markdown'

export const MAX_IMPORT_ENTRIES = 256
export const MAX_IMPORT_DOCUMENTS = 32
export const MAX_IMPORT_TOTAL_BYTES = 2 * 1024 * 1024

/** `name` is a display label, never opened as a path. The picker owns the
 * handle and must reject an oversized read, not return truncated contents. */
export type SelectedImportFile = {
  name: string
  sizeBytes?: number
  readText: (maxBytes: number) => Promise<string>
}
export type ImportSelection =
  | {kind: 'file'; file: SelectedImportFile}
  | {kind: 'folder'; entries: readonly SelectedImportFile[]}

export type PreparedFiles = {
  documents: Array<LatexImportResult & {filename: string; format: 'markdown' | 'latex'}>
  skipped: number
  message?: string
}

/** Prepare in picker order. Unsupported folder entries are never read. No
 * publication or partial result if any selected document cannot be prepared. */
export async function prepareImportFiles(selection: ImportSelection): Promise<PreparedFiles> {
  const entries = selection.kind === 'file' ? [selection.file] : selection.entries
  if (entries.length > MAX_IMPORT_ENTRIES) throw new Error(`Select at most ${MAX_IMPORT_ENTRIES} file entries.`)
  const files: Array<{entry: SelectedImportFile; filename: string; format: 'markdown' | 'latex'}> = []
  let declared = 0
  for (const entry of entries) {
    if (entry.name.length > 1024 || /[\p{Cc}\p{Surrogate}]/u.test(entry.name)) throw new Error('Invalid file name.')
    const filename = entry.name.split(/[\\/]/).pop() ?? ''
    const format = /\.(md|markdown|mdown|mkd|mkdn)$/i.test(filename)
      ? 'markdown'
      : /\.(tex|latex)$/i.test(filename)
        ? 'latex'
        : undefined
    if (!format) continue
    if (entry.sizeBytes !== undefined) {
      if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0 || entry.sizeBytes > MAX_MARKDOWN_IMPORT_BYTES)
        throw new Error('Invalid file size or file exceeds 256 KiB.')
      declared += entry.sizeBytes
    }
    files.push({entry, filename, format})
  }
  if (files.length > MAX_IMPORT_DOCUMENTS || declared > MAX_IMPORT_TOTAL_BYTES)
    throw new Error('Imports are limited to 32 documents and 2 MiB in total.')
  const result: PreparedFiles = {documents: [], skipped: entries.length - files.length}
  if (!files.length) {
    result.message =
      selection.kind === 'folder'
        ? 'No Markdown or LaTeX files were found in this folder.'
        : 'Select a Markdown or LaTeX file.'
    return result
  }
  let remaining = MAX_IMPORT_TOTAL_BYTES
  for (const {entry, filename, format} of files) {
    const limit = Math.min(remaining, MAX_MARKDOWN_IMPORT_BYTES)
    if ((entry.sizeBytes ?? 0) > limit) throw new Error('Selected files exceed the remaining import budget.')
    const text = await entry.readText(limit)
    if (typeof text !== 'string' || text.length > limit)
      throw new Error('File exceeds the import limit or is not text.')
    const size = new TextEncoder().encode(text).length
    if (size > limit) throw new Error('File exceeds the import limit.')
    remaining -= size
    const converted = format === 'latex' ? importLatex(text, filename) : importMarkdown(text, filename)
    result.documents.push({...converted, filename, format})
  }
  return result
}
