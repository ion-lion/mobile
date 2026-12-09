import {toolEditSession, readDraftSnapshot} from './tool-edit-session'
import {testToolDraft} from './tool-runs'
import {loadDraftToolForm, checkDraftOutput, validateToolInput} from './tool-form'
import {base64} from '@scure/base'
import {signerFor} from '../identity'
import {executePublishedTool, toolFields, toolOutput} from './tool-page'
import {loadToolContext} from './load'
import {recentVisits, saveRecent} from './recents'
// pkg:read — the sources app.contract's read resources ask. `epoch` is bumped by pull to refresh: a new epoch drops
// the module caches for that server, so the next answer is fresh (the old one stays on screen while it loads).
import type {Bookmark, BookmarkCheck} from './bookmarks'
import {parseSeedAddress} from './address'
import {openSite} from './open-site'
import type {Sources} from '../../app.contract.d.ts'
import {nativeViewHref} from './ids'
import {forgetAll, loadAuthors, loadBookmarkChanges, loadDirectory, loadDocs} from './load'

const epochs = new Map<string, number>()
function epochSeen(server: string, epoch: number) {
  if (epoch !== (epochs.get(server) ?? 0)) {
    forgetAll(server)
  }
  epochs.set(server, epoch)
}

// One current-owner bookmark resource. Exact keys its answer by all three arguments. A new
// request also cancels queued lookups; let already-started GETs drain before using their slots.
let bookmarkGeneration = 0
let bookmarkDrain = Promise.resolve()
export function readBookmarkChanges([server, refs, _epoch]: [string, Bookmark[], number]): Promise<BookmarkCheck[]> {
  const generation = ++bookmarkGeneration
  const current = () => generation === bookmarkGeneration
  const batch = bookmarkDrain.then(() => (current() ? loadBookmarkChanges(server, refs, current) : []))
  bookmarkDrain = batch.then(
    () => {},
    () => {},
  )
  return batch
}

const maxPickedBytes = 4 * 1024 * 1024
const maxShareBytes = 16 * 1024 * 1024
let latestFiles: {owner: string; files: ReturnType<typeof toolOutput>['files']} | undefined

const readSources: Partial<Sources> = {
  readSaveToolFile: async ([owner, index], _store, storage) => {
    const file = latestFiles?.owner === owner ? latestFiles.files[index] : undefined
    if (!file) return {owner, path: '', error: 'This file is no longer available.'}
    const path = 'app:/tmp/tool-output/' + (file.name.split(/[/\\]/).pop() || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96)
    if (!/\/[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(path) || file.size > maxShareBytes)
      return {owner, path: '', error: 'This file cannot be shared on this device.'}
    try {
      try { await storage.fs.mkdir('app:/tmp/tool-output') }
      catch (cause) { if ((cause as {code?: string}).code !== 'EEXIST') throw cause }
      await storage.fs.atomicWriteFile(path, base64.decode(file.data))
      return {owner, path, error: ''}
    } catch { return {owner, path: '', error: 'Could not prepare the file. Try Save again.'} }
  },
  readEditTool: (args, store, storage) => toolEditSession(args, store, storage),
  readToolForm: async ([server, ref, version, live, account, revision], store, storage) => {
    const empty = {server, ref, version, live, revision, fields: [], host: '', environment: '', error: '', schemaError: ''}
    if (!ref) return empty
    try {
      const {doc, target} = await loadToolContext(server, ref, version, live)
      const form = {...empty, host: target.server ? target.label : '', environment: target.server, error: target.error}
      try {
        const draft = live && revision ? await readDraftSnapshot(server, ref, version, account, revision, store, storage) : undefined
        return {...form, fields: draft ? await loadDraftToolForm(server, draft.inputSchema) : await toolFields(server, doc)}
      }
      catch (cause) { return {...form, schemaError: cause instanceof Error ? cause.message : 'Could not load the tool input schema.'} }
    } catch (cause) { return {...empty, error: cause instanceof Error ? cause.message : 'Could not load the tool context.'} }
  },
  readRunTool: async ([owner, server, ref, version, environment, account, revision, edits, pickedFiles, now], store, storage) => {
    latestFiles = undefined
    const empty = {owner, errors: [], status: '', detail: '', duration: '', output: '', printed: '', mismatch: '', files: []}
    try {
      const signer = signerFor(store, account)
      if (!signer) throw new Error('Choose an identity in Me before running a tool.')
      const {doc, target} = await loadToolContext(server, ref, version, true)
      if (target.error) throw new Error(target.error)
      if (target.server !== environment) throw new Error('The host changed. Refresh this page before running it.')
      const draft = revision ? await readDraftSnapshot(server, ref, version, account, revision, store, storage) : undefined
      const fields = draft ? await loadDraftToolForm(server, draft.inputSchema) : await toolFields(server, doc)
      const inputs = edits.filter(e => !pickedFiles.some(f => f.field === e.name))
      let total = 0
      for (const file of pickedFiles) {
        if (!fields.some(f => f.name === file.field && f.kind === 'file') ||
          !/^app:\/tmp\/picked\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?$/.test(file.path))
          return {...empty, errors: [`${file.field}: choose a file again.`]}
        try {
          const size = (await storage.fs.stat(file.path)).size
          total += size
          if (total > maxPickedBytes) return {...empty, errors: ['Selected files must total 4 MB or less.']}
          const bytes = new Uint8Array(await storage.fs.readFile(file.path))
          if (bytes.length !== size) throw new Error('File changed')
          inputs.push({name: file.field, value: JSON.stringify({name: file.name, mimeType: file.type || 'application/octet-stream', data: base64.encode(bytes)})})
        } catch { return {...empty, errors: [`${file.field}: could not read the selected file.`]} }
      }
      const run = async () => {
        if (!draft) return executePublishedTool(target, doc, fields, inputs, signer, now)
        const checked = validateToolInput(fields, inputs)
        if (checked.missing || checked.errors.length) return {errors: checked.errors}
        // After file IO and schema resolution, reject a superseded snapshot before dispatch.
        await readDraftSnapshot(server, ref, version, account, revision, store, storage)
        return {errors: [], result: await testToolDraft(target, {source: draft.source}, checked.input, signer, now)}
      }
      const {errors, result} = await run()
      if (!result) return {...empty, errors}
      const {text, files} = toolOutput(result.output)
      latestFiles = {owner, files}
      return {...empty, status: result.error === undefined ? 'Succeeded' : 'Failed', detail: result.error ?? '',
        printed: result.logs?.slice(0, 32000) ?? '',
        mismatch: draft && result.error === undefined ? await checkDraftOutput(server, draft.outputSchema, result.output) : '',
        duration: result.durationMs === undefined ? '' : `${result.durationMs} ms`, output: text,
        files: files.map(({name, size}) => ({name, size}))}
    } catch (cause) { return {...empty, detail: cause instanceof Error ? cause.message : 'Could not complete this run.'} }
  },
  readRecentVisits: (_args, store) => recentVisits(store),
  readSaveRecent: ([kind, url, server, title], store) => saveRecent(store, kind, url, server, title),
  readOpenSite: async ([input, asWeb]) => {
    const reply = openSite(input, asWeb)
    if (asWeb || reply.error) return {...reply, nativeHref: '', origin: ''}
    const url = reply.url.startsWith('@site:')
      ? `https://${reply.url.slice(6)}`
      : reply.url.replace(/^[a-z]+:/i, (scheme) => scheme.toLowerCase())
    const parsed = parseSeedAddress(url)
    const origin = parsed.kind === 'seed' ? parsed.source.origin : parsed.kind === 'invalid' ? null : parsed.origin
    return {url, error: '', origin: origin ?? '', nativeHref: nativeViewHref(url) ?? ''}
  },
  // WORKAROUND (Exact): the web build's server render (host/web-js/build.mjs `main-server.js`)
  // installs no reserved `exactTime` answer, so once the app has any TS source the prerender asks the data module
  // for it and the build fails. Browser and native hosts answer `exactTime` themselves before the data module is
  // asked, so this is reached only by that prerender. The lead may move this into app.ts.
  readDocs: async ([server, refs, epoch]) => {
    epochSeen(server, epoch)
    return loadDocs(server, refs)
  },
  readDirectory: async ([server, uid, epoch]) => {
    epochSeen(server, epoch)
    return loadDirectory(server, uid)
  },
  readAuthors: async ([server, uids, epoch]) => {
    epochSeen(server, epoch)
    return loadAuthors(server, uids)
  },
}

// The reserved-source workaround (comment above): typed outside `Sources`, which has no `exactTime` key.
export const sources = {...readSources, exactTime: async () => ({epochAtZero: 0, utcOffset: 0})} as Partial<Sources>
