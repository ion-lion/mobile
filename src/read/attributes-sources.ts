import {CID} from 'multiformats/cid'
import {create as digest} from 'multiformats/hashes/digest'
import {sha256} from '@noble/hashes/sha2.js'
import type {Sources, Storage} from '../../app.contract.d.ts'
import {signerFor} from '../identity'
import {attributeRows, attributeTarget, attributeValues} from './attribute-form'
import {loadDocumentAttributes, hasPendingDocumentAttributes, saveDocumentAttributes, type DocumentAttributesSession} from './document-attributes'

const reason = (e: unknown) => e instanceof Error ? e.message : String(e)
let opened: {visit: number; session: DocumentAttributesSession} | undefined
let newestVisit = 0
const prepared = new Map<string, {cid: string; data: Uint8Array}>()
async function prepareImage(storage: Storage, path: string) {
  const name = /^app:\/tmp\/picked\/([A-Za-z0-9_-]+\.[A-Za-z0-9]+)$/.exec(path)?.[1]
  if (!name) throw new Error('Choose the image again from Photos or Files.')
  const cached = prepared.get(path)
  if (cached) return cached
  const output = `app:/tmp/attribute-images/${name}.jpg`
  try {
    await storage.fs.mkdir('app:/tmp/attribute-images')
    await storage.fs.compressImage(path, output, {maxDimension: 1600, maxBytes: 220_000})
    const data = new Uint8Array(await storage.fs.readFile(output))
    if (!data.byteLength || data.byteLength > 220_000) throw new Error('The chosen image could not be resized.')
    const blob = {cid: CID.createV1(0x55, digest(0x12, sha256(data))).toString(), data}
    prepared.set(path, blob)
    return blob
  } finally {
    await storage.fs.rm(output).catch(() => {})
  }
}
export const attributeSources: Partial<Sources> = {
  readLoadAttributes: async ([visit, server, account, path, address, displayed, signer], store) => {
    const empty = {visit, error: '', writable: false, historical: false, version: '', latestUrl: '', rows: []}
    if (!visit) return empty
    const target = attributeTarget(account, path, address, displayed)
    if (newestVisit !== visit) prepared.clear()
    newestVisit = visit
    try {
      const session = await loadDocumentAttributes(server, account, path === '' ? '' : '/' + path, target.selector || (!target.matches ? displayed : ''), signer)
      if (newestVisit === visit) opened = {visit, session}
      return {...empty, historical: target.historical, latestUrl: target.latestUrl, version: session.documentVersion, rows: attributeRows(session), writable: target.matches && session.canWrite && !!signerFor(store, signer)}
    } catch (e) {
      return {...empty, error: reason(e)}
    }
  },
  readPublishAttributes: async ([visit, server, account, path, signer, version, edits, nowMs], store, storage) => {
    const failed = {visit, ok: false, notice: '', error: '', unresolved: false, versionNumber: 0}
    try {
      const current = opened
      if (!current || current.visit !== visit || newestVisit !== visit) throw new Error('Reopen Attributes before saving.')
      const {session} = current
      if (session.server !== server || session.account !== account || session.path !== (path ? '/' + path : '') || session.documentVersion !== version || signer !== session.signerUid) throw new Error('The document or signing identity changed.')
      const assets = new Map<string, {cid: string; data: Uint8Array}>()
      const mapped = []
      for (const edit of edits) {
        if (edit.kind !== 'picked-image') { mapped.push(edit); continue }
        if (edit.key.length !== 1 || !['icon', 'cover'].includes(edit.key[0]!)) throw new Error('This field does not accept an image.')
        const asset = await prepareImage(storage, edit.value)
        assets.set(asset.cid, asset)
        mapped.push({...edit, kind: 'text', value: `ipfs://${asset.cid}`})
      }
      const result = await saveDocumentAttributes(store, session, attributeValues(mapped), () => newestVisit === visit, Math.round(nowMs), [...assets.values()])
      return {...failed, ok: true, versionNumber: result.versionNumber, notice: !result.valuesKept ? 'The save was published, but a newer edit changed some values.' : result.concurrent ? 'Someone else also changed this document. Your values were kept.' : ''}
    } catch (e) {
      return {...failed, error: reason(e), unresolved: !!opened && opened.visit === visit && hasPendingDocumentAttributes(opened.session)}
    }
  },
}
