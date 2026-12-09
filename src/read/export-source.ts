import type {Sources, Storage} from '../../app.contract.d.ts'
import {planDocumentExport} from './document-export'
import {refOf} from './ids'
import {fetchDocument} from './load'

const ROOT = 'app:/tmp/document-export'
const LIMIT = 32 * 1024 * 1024
const ID = /^[a-f0-9]{32}$/
const message = (error: unknown) => error instanceof Error ? error.message : 'The export could not be prepared.'
const discard = (storage: Storage, id: string) => storage.fs.rm(`${ROOT}/${id}`).catch(() => {})

async function download(source: string, server: string, limit: number): Promise<Uint8Array> {
  const url = /^ipfs:\/\//i.test(source) ? `${server}/ipfs/${source.slice(7)}` : source
  const response = await fetch(url, {credentials: 'omit'})
  if (!response.ok || Number(response.headers.get('content-length')) > limit) throw new Error('Media unavailable.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!bytes.length || bytes.length > limit) throw new Error('Media unavailable.')
  return bytes
}

export const exportSources: Partial<Sources> = {
  readPrepareExport: async ([server, uid, path, revision], _store, storage) => {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
    try {
      if (!revision) throw new Error('The displayed revision is unavailable.')
      const {doc} = await fetchDocument(server, refOf(uid, path ? path.split('/') : []), revision, new Set(), true)
      const plan = planDocumentExport(doc)
      const directory = `${ROOT}/${id}/${plan.folder}`
      await storage.fs.mkdir(directory)
      const included = new Set<string>()
      let remaining = LIMIT
      for (const {source, filename} of plan.media) {
        if (remaining <= 0) break
        try {
          const data = await download(source, server, remaining)
          await storage.fs.atomicWriteFile(`${directory}/${filename}`, data)
          remaining -= data.length
          included.add(source)
        } catch {
          // Missing media is reported once per distinct asset. Markdown retains its original reference.
        }
      }
      await storage.fs.atomicWriteFile(`${directory}/${plan.markdownFilename}`, new TextEncoder().encode(plan.markdown(included)))
      return {id, folder: plan.folder, title: plan.title, missing: plan.media.length - included.size, error: ''}
    } catch (error) {
      await discard(storage, id)
      return {id: '', folder: '', title: '', missing: 0, error: message(error)}
    }
  },
  readShareExport: async ([id, folder, present], _store, storage, native) => {
    if (!ID.test(id)) return {status: 'failed', error: 'Invalid export folder.'}
    try {
      if (!present) return {status: 'canceled', error: ''}
      if (!native?.available) return {status: 'failed', error: 'Folder sharing is only available on iOS.'}
      const result = await native.later({op: 'shareDocumentFolder', id, folder}) as {status?: string; error?: string}
      if (result.status === 'shared' || result.status === 'canceled') return {status: result.status, error: ''}
      return {status: 'failed', error: result.error || 'The destination did not confirm the export.'}
    } catch (error) {
      return {status: 'failed', error: message(error)}
    } finally {
      await discard(storage, id)
    }
  },
}
