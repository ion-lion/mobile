import type {Sources} from '../../app.contract.d.ts'
import {signerFor} from '../identity'
import {attributeRows, attributeTarget, attributeValues} from './attribute-form'
import {loadDocumentAttributes, saveDocumentAttributes, type DocumentAttributesSession} from './document-attributes'

const reason = (e: unknown) => e instanceof Error ? e.message : String(e)
let opened: {visit: number; session: DocumentAttributesSession} | undefined
let newestVisit = 0
export const attributeSources: Partial<Sources> = {
  readLoadAttributes: async ([visit, server, account, path, address, displayed, signer], store) => {
    const empty = {visit, error: '', writable: false, historical: false, version: '', latestUrl: '', rows: []}
    if (!visit) return empty
    const target = attributeTarget(account, path, address, displayed)
    newestVisit = visit
    try {
      const session = await loadDocumentAttributes(server, account, path === '' ? '' : '/' + path, target.selector || (!target.matches ? displayed : ''), signer)
      if (newestVisit === visit) opened = {visit, session}
      return {...empty, historical: target.historical, latestUrl: target.latestUrl, version: session.documentVersion, rows: attributeRows(session), writable: target.matches && session.canWrite && !!signerFor(store, signer)}
    } catch (e) {
      return {...empty, error: reason(e)}
    }
  },
  readPublishAttributes: async ([visit, server, account, path, signer, version, edits, nowMs], store) => {
    const failed = {visit, ok: false, notice: '', error: ''}
    try {
      const current = opened
      if (!current || current.visit !== visit || newestVisit !== visit) throw new Error('Reopen Attributes before saving.')
      const {session} = current
      if (session.server !== server || session.account !== account || session.path !== (path ? '/' + path : '') || session.documentVersion !== version || signer !== session.signerUid) throw new Error('The document or signing identity changed.')
      const result = await saveDocumentAttributes(store, session, attributeValues(edits), () => newestVisit === visit, Math.round(nowMs))
      return {...failed, ok: true, notice: !result.valuesKept ? 'The save was published, but a newer edit changed some values.' : result.concurrent ? 'Someone else also changed this document. Your values were kept.' : ''}
    } catch (e) {
      return {...failed, error: reason(e)}
    }
  },
}
