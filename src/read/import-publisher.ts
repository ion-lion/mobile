import {principalFromEd25519} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity'
import {api} from './client'
import {childAddress} from './create-document'
import {creationPermission} from './create-document-flow'
import type {ImportPort, PlannedImport} from './import-plan'
import {ChildAddressTaken, prepareNewDocument} from './publish-new-document'

/** The only write is the guarded create endpoint. Never substitute PublishBlobs. */
export function importPublisher(identity: () => {account: string; store: SecretStore} | undefined,
    now: () => number, request = api, post: typeof fetch = fetch): ImportPort {
  const pending = new WeakMap<PlannedImport['blocks'], Map<string, Awaited<ReturnType<typeof prepareNewDocument>>>>()
  const key = (target: Parameters<ImportPort['authorize']>[0], path: readonly string[]) => JSON.stringify([target.server, target.account, target.signer, path])
  async function resource(target: Parameters<ImportPort['authorize']>[0], path: readonly string[]) {
    const r = await request(target.server, 'Resource', {id: childAddress({account: target.account, path: [...path]})})
    if (r?.id?.uid !== target.account || !Array.isArray(r.id.path) || r.id.path.length !== path.length ||
      !path.every((s, i) => r.id.path[i] === s)) throw new Error('The server did not confirm this address.')
    return r
  }
  async function permission(target: Parameters<ImportPort['authorize']>[0]) {
    const active = identity()
    if (!active || active.account !== target.signer) return
    const parent = {account: target.account, path: [...target.path]}
    const root = await resource(target, parent.path)
    const expectedPath = parent.path.length ? `/${parent.path.join('/')}` : ''
    if (root.type !== 'document' || root.document?.account !== target.account || root.document?.path !== expectedPath) return
    const grant = await creationPermission(active.store, target.server, target.signer, parent, request)
    const latest = identity()
    if (grant.allowed && latest?.account === target.signer && signerFor(latest.store, target.signer)) return grant
  }
  return {
    authorize: async (target) => !!await permission(target),
    async inspect(target, path, candidate) {
      const r = await resource(target, path)
      if (r.type === 'not-found') return {kind: 'free'}
      if (r.type === 'document' && typeof r.document?.version === 'string') {
        const prepared = candidate && pending.get(candidate.blocks)?.get(key(target, path))
        // An uncertain request that actually landed may only be reconciled by exact replay.
        if (prepared?.version === r.document.version) return {kind: 'free'}
        return {kind: 'document', version: r.document.version}
      }
      if (r.type === 'redirect' || r.type === 'tombstone') return {kind: 'reserved'}
      throw new Error('Could not check this address. Try again.')
    },
    async publish(target, entry) {
      if (entry.expectedVersion !== null || !entry.path.length ||
          key(target, entry.destination) !== key(target, [...target.path, ...entry.path]))
        throw new Error('Only new documents under this destination can be imported.')
      const active = identity()
      const signer = active?.account === target.signer && signerFor(active.store, target.signer)
      if (!signer) throw new Error('The signing identity has changed.')
      const grant = await permission(target)
      if (!grant) throw new Error('The signing identity or destination permission changed.')
      const destination = key(target, entry.destination)
      let requests = pending.get(entry.blocks)
      if (!requests) pending.set(entry.blocks, requests = new Map())
      let prepared = requests.get(destination)
      if (!prepared) {
        prepared = await prepareNewDocument({server: target.server, signerAccount: target.signer,
          parent: {account: target.account, path: [...target.path]}, kind: 'document', title: entry.title,
          manualSegment: null, imported: {path: entry.path, blocks: entry.blocks}, capability: grant.capability || undefined,
          timestampMs: now()}, {principal: principalFromEd25519(signer.publicKey), sign: async (data) => signer.sign(data)})
        requests.set(destination, prepared)
      }
      try {
        await prepared.submit((url, init) => {
          const latest = identity()
          if (!latest || latest.account !== target.signer || !signerFor(latest.store, target.signer))
            throw new Error('The signing identity has changed.')
          return post(url, init)
        })
      } catch (err) {
        if (err instanceof ChildAddressTaken) requests.delete(destination)
        throw err
      }
      requests.delete(destination)
      return {address: prepared.address}
    },
  }
}
