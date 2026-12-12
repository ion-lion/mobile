// Exact integration contract: docRepublish(server, account, address, parent, segment, mode, nowMs: number).
// Exact forbids Date.now() in data sources. Pass epochAtZero + performanceNow() at the publish tap;
// pass 0 for check (check never signs or posts). Modes: 'publish' and 'check'. Other signatures unchanged.
import {signerFor, type SecretStore} from '../identity'
import {parseSeedAddress} from './address'
import {docDestinations} from './doc-destinations'
import {readDraft, saveDraft, type DraftPayload, type DraftFileSystem} from './draft-store'
import {loadDuplicateDraft} from './duplicate-draft'
import {documentAddress, republishDestination, republishDocument, verifyRepublish, writerCapability, type DocumentAddress} from './republish'

type Storage = {fs: DraftFileSystem}
const message = (error: unknown) => error instanceof Error ? error.message : 'The document action failed.'
const noDraft = (error: string) => ({id: '', title: '', parent: '', visibility: '', error})

function requireSigner(store: SecretStore, account: string) {
  if (!account || !signerFor(store, account)) throw new Error('This identity’s key is not on this device.')
}
function address(value: string, allowRoot = false): DocumentAddress {
  const parsed = parseSeedAddress(value)
  if (parsed.kind === 'seed' && parsed.source.kind === 'account' &&
      parsed.rawQuery === null && parsed.rawFragment === null &&
      (parsed.target.kind === 'publication' || parsed.target.kind === 'resource')) {
    const ref = {uid: parsed.source.uid, path: parsed.target.path}
    if ((allowRoot || ref.path.length) && value === documentAddress(ref)) return ref
  }
  throw new Error('Enter a canonical, unversioned hm:// document address.')
}
function summary(id: string, draft: DraftPayload) {
  return {id, title: draft.title, parent: documentAddress({uid: draft.parent.account, path: draft.parent.path}), visibility: draft.visibility, error: ''}
}

export const docActionSources = {
  docActionsAccess: async ([server, account, source]: string[], store: SecretStore) => {
    try {
      if (!server || !source) return {canDuplicate: false}
      requireSigner(store, account)
      await writerCapability(server, account, address(source))
      return {canDuplicate: true}
    } catch { return {canDuplicate: false} }
  },
  docDuplicate: async ([server, account, source, revision]: string[], store: SecretStore, storage: Storage) => {
    try {
      if (!server) throw new Error('Choose a server.')
      requireSigner(store, account)
      const draft = await loadDuplicateDraft(server, account, address(source), revision)
      return summary(await saveDraft(storage.fs, account, draft), draft)
    } catch (e) { return noDraft(message(e)) }
  },
  docDraft: async ([account, id]: string[], store: SecretStore, storage: Storage) => {
    if (!id) return noDraft('')
    try {
      requireSigner(store, account)
      return summary(id, await readDraft(storage.fs, account, id))
    } catch (e) { return noDraft(message(e)) }
  },
  docDestinations: async ([server, account, visit]: string[], store: SecretStore) => {
    if (!visit) return {visit, spaces: [], error: ''}
    try {
      if (!server) throw new Error('Choose a server.')
      requireSigner(store, account)
      return await docDestinations(server, account, visit)
    } catch (e) { return {visit, spaces: [], error: message(e)} }
  },
  docRepublish: async ([server, account, value, parentValue, segment, mode, nowMs]: [string, string, string, string, string, string, number], store: SecretStore) => {
    try {
      if (!server) throw new Error('Choose a server.')
      const source = address(value), parent = address(parentValue, true)
      if (mode === 'check') return await verifyRepublish(server, republishDestination(parent, segment), source)
      if (mode !== 'publish') throw new Error('Unknown republish action.')
      if (!Number.isSafeInteger(Math.round(nowMs)) || nowMs <= 0) throw new Error('Could not determine the publication time.')
      return await republishDocument({server, account, source, parent, segment, nowMs}, store)
    } catch (e) { return {status: mode === 'check' ? 'unconfirmed' : 'failed', url: '', error: message(e)} }
  },
}
