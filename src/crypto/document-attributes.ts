import {CID} from 'multiformats/cid'
import {createChange, createChangeOps} from './change'
import {createVersionRef} from './ref'
import type {AnySigner} from './signer'

export type AttributeEdit = {key: string[]; value: string | number | boolean | null}
export type AttributePublishBase = {genesis: string; version: string; depth: number; generation: number}

/** Sign explicit attribute paths only. A null value removes that path (including its subtree). */
export async function signDocumentAttributes(
  input: {
    account: string
    path: string
    base: AttributePublishBase
    edits: AttributeEdit[]
    timestampMs: number
    capability?: string
    visibility?: 'Private'
  },
  signer: AnySigner,
) {
  const {account, path, base, edits, timestampMs, capability, visibility} = input
  if (!edits.length) throw new Error('There are no attribute changes to save.')
  for (const {key, value} of edits) {
    if (!key.length || key.some((part) => !part)) throw new Error('Enter an attribute name.')
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('Enter a whole number.')
  }
  const {unsignedBytes} = createChangeOps({
    ops: edits.map((edit) => ({type: 'SetAttributes', attrs: [edit]})),
    genesisCid: CID.parse(base.genesis),
    deps: base.version.split('.').map((id) => CID.parse(id)),
    depth: base.depth + 1,
    timestampMs,
  })
  const change = await createChange(unsignedBytes, signer)
  const version = change.cid.toString()
  const ref = await createVersionRef(
    {space: account, path, genesis: base.genesis, version, generation: base.generation, timestampMs, capability, visibility},
    signer,
  )
  return {version, blobs: [{cid: version, data: change.bytes}, ...ref.blobs]}
}
