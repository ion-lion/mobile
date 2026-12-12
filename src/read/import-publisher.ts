import {principalFromEd25519} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity'
import {api} from './client'
import {parseSeedAddress} from './address'
import {childAddress, childDestination} from './create-document'
import {seedOrigin, type ImportPost} from './import-api'
import {creationPermission} from './create-document-flow'
import type {ImportPort, PlannedImport} from './import-plan'
import {OverwriteConflict, prepareDocumentOverwrite} from './publish-document-overwrite'
import {ChildAddressTaken, prepareNewDocument} from './publish-new-document'

/** Import writes only through the guarded create and overwrite endpoints. */
export function importPublisher(identity: () => {account: string; store: SecretStore} | undefined,
    now: () => number, request = api, post: ImportPost = fetch): ImportPort {
  type Pending = {base: string | null; prepared: Awaited<ReturnType<typeof prepareNewDocument>>}
  const pending = new WeakMap<PlannedImport['blocks'], Map<string, Pending>>()
  const key = (target: Parameters<ImportPort['authorize']>[0], path: readonly string[]) => JSON.stringify([target.server, target.account, target.signer, path])
  async function resource(target: Parameters<ImportPort['authorize']>[0], path: readonly string[]) {
    const r = await request(seedOrigin(target.server), 'Resource', {id: childAddress({account: target.account, path: [...path]})})
    if (r?.id?.uid !== target.account || !Array.isArray(r.id.path) || r.id.path.length !== path.length ||
      !path.every((s, i) => r.id.path[i] === s)) throw new Error('The server did not confirm this address.')
    return r
  }
  const activeSigner = (account: string) => {
    const active = identity()
    return active?.account === account ? signerFor(active.store, account) : null
  }
  async function permission(target: Parameters<ImportPort['authorize']>[0]) {
    const active = identity()
    if (!active || !activeSigner(target.signer)) return
    const parent = {account: target.account, path: [...target.path]}
    const root = await resource(target, parent.path)
    const expectedPath = parent.path.length ? `/${parent.path.join('/')}` : ''
    if (root.type !== 'document' || root.document?.account !== target.account || root.document?.path !== expectedPath) return
    const grant = await creationPermission(active.store, seedOrigin(target.server), target.signer, parent, request)
    const latest = identity()
    if (grant.allowed && latest?.account === target.signer && signerFor(latest.store, target.signer)) return grant
  }
  return {
    authorize: async (target) => !!await permission(target),
    async inspect(target, path, candidate) {
      const r = await resource(target, path)
      const replay = candidate && pending.get(candidate.blocks)?.get(key(target, path))
      if (r.type === 'not-found') return replay?.base ? {kind: 'reserved'} : {kind: 'free'}
      if (r.type === 'document') {
        const d = r.document
        if (d?.account !== target.account || d.path !== (path.length ? `/${path.join('/')}` : '') ||
            typeof d.version !== 'string' || !d.version) throw new Error('The server did not confirm this document.')
        // A lost acknowledgement may be reconciled only by replaying the signed pair.
        // Still require fresh WordPress overwrite consent on the next preview.
        if (replay && d.version === replay.prepared.version)
          return replay.base === null ? {kind: 'free'} : {kind: 'document', version: replay.base}
        if (d.visibility !== 'DEFAULT' && d.visibility !== 'PUBLIC') return {kind: 'reserved'}
        if (replay && d.version !== replay.base) return {kind: 'reserved'}
        return {kind: 'document', version: d.version}
      }
      if (r.type === 'redirect' || r.type === 'tombstone') return {kind: 'reserved'}
      throw new Error('Could not check this address. Try again.')
    },
    async publish(target, entry) {
      let child = {account: target.account, path: [...target.path]}
      for (const segment of entry.path) {
        const next = childDestination(child, entry.title, segment)
        if (!next) throw new Error('Invalid import destination.')
        child = next
      }
      const destination = key(target, entry.destination)
      const parsed = parseSeedAddress(childAddress(child))
      if (!entry.path.length || destination !== key(target, child.path) || parsed.kind !== 'seed' ||
          parsed.source.kind !== 'account' || parsed.source.uid !== target.account || (parsed.target.kind !== 'resource' && parsed.target.kind !== 'publication') ||
          key(target, parsed.target.path) !== destination)
        throw new Error('Invalid import destination.')
      const signer = activeSigner(target.signer)
      if (!signer) throw new Error('The signing identity has changed.')
      const grant = await permission(target)
      if (!grant) throw new Error('The signing identity or destination permission changed.')
      let requests = pending.get(entry.blocks)
      if (!requests) pending.set(entry.blocks, requests = new Map())
      let replay = requests.get(destination)
      const base = entry.expectedVersion
      const checkSigner = () => {
        if (!activeSigner(target.signer)) throw new Error('The signing identity has changed.')
      }
      if (replay && replay.base !== base) throw new Error('Review the original publish before changing the expected version.')
      if (!replay) {
        const signingKey = {principal: principalFromEd25519(signer.publicKey), sign: async (data: Uint8Array) => {
          checkSigner()
          return signer.sign(data)
        }}
        const capability = grant.capability || undefined
        let prepared
        if (base !== null) {
          const r = await resource(target, child.path)
          if (r.type !== 'document') throw new OverwriteConflict()
          checkSigner()
          prepared = await prepareDocumentOverwrite(target, entry, r.document, capability, signingKey, post)
        } else {
          prepared = await prepareNewDocument({server: target.server, signerAccount: target.signer,
            parent: {account: target.account, path: [...target.path]}, kind: 'document', title: entry.title,
            manualSegment: null, imported: {path: entry.path, blocks: entry.blocks}, capability, timestampMs: now()}, signingKey)
        }
        replay = {base, prepared}
        requests.set(destination, replay)
      }
      try {
        await replay.prepared.submit((url, init) => {
          checkSigner()
          return post(url, init)
        })
      } catch (err) {
        if (err instanceof ChildAddressTaken || err instanceof OverwriteConflict) requests.delete(destination)
        throw err
      }
      requests.delete(destination)
      return {address: replay.prepared.address}
    },
  }
}
