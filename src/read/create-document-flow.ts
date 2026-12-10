import {CID} from 'multiformats/cid'
import {principalFromEd25519} from '../crypto/primitives'
import {signerFor, type SecretStore} from '../identity'
import {api} from './client'
import {childAddress, childDestination, checkChildAddress, type ChildDestination} from './create-document'
import {ChildAddressTaken, prepareNewDocument, type NewDocumentInput} from './publish-new-document'

/** Only recursive write grants permit creating a child. Compare segment boundaries, not string prefixes. */
export function childWriterGrant(capabilities: unknown, delegate: string, parent: ChildDestination) {
  if (!Array.isArray(capabilities)) return ''
  const parentPath = parent.path.length ? `/${parent.path.join('/')}` : ''
  for (const c of capabilities) {
    if (!c || c.delegate !== delegate || c.role !== 'WRITER' || c.isExact || c.noRecursive ||
        typeof c.path !== 'string' || (c.path !== '' && c.path !== parentPath && !parentPath.startsWith(`${c.path}/`))) continue
    if (c.account && c.account !== parent.account) continue
    if (typeof c.id !== 'string') continue
    try { return CID.parse(c.id).toString() } catch { /* ignore malformed grants */ }
  }
  return ''
}

export async function creationPermission(store: SecretStore, server: string, signer: string, parent: ChildDestination, request = api) {
  if (!server || !signer || !parent.account || !signerFor(store, signer)) return {allowed: false, capability: ''}
  if (signer === parent.account) return {allowed: true, capability: ''}
  const reply = await request(server, 'ListCapabilities', {targetId: childAddress(parent)})
  const capability = childWriterGrant(reply?.capabilities, signer, parent)
  return {allowed: !!capability, capability}
}

export async function creationAvailability(server: string, parent: ChildDestination, title: string, manualSegment: string | null, request = api) {
  const destination = childDestination(parent, title, manualSegment)
  if (!title.trim() || !destination) return {candidate: '', status: 'invalid'}
  return checkChildAddress(server, destination, request)
}

/** One active sheet and at most one signed request. Never re-sign after an uncertain submit. */
export function newCreationPublisher({prepare = prepareNewDocument, request = api} = {}) {
  let current: {sheet: string; fingerprint: string; prepared: Awaited<ReturnType<typeof prepareNewDocument>>} | undefined
  return async (store: SecretStore, sheet: string, input: NewDocumentInput, resolveImages?: () => Promise<Pick<NewDocumentInput, 'icon' | 'cover'>>) => {
    const fingerprint = JSON.stringify({...input, timestampMs: 0})
    const errorReply = (error: string, status = 'error') => ({sheet, status, error, address: ''})
    if (current?.sheet !== sheet) current = undefined
    if (current && current.fingerprint !== fingerprint) return errorReply('Retry the original publish before editing.', 'retry')
    try {
      const key = signerFor(store, input.signerAccount)
      if (!key) return errorReply('This identity’s key is not on this device.', current ? 'retry' : 'error')
      if (!current) {
        const preflight = await creationAvailability(input.server, input.parent, input.title, input.manualSegment, request)
        if (preflight.status === 'taken') return errorReply('This address is taken. Choose another.', 'taken')
        if (preflight.status !== 'free') return errorReply('Enter a title and a valid address.')
        const prepared = await prepare({...input, ...await resolveImages?.()}, {principal: principalFromEd25519(key.publicKey), sign: async (data) => key.sign(data)})
        current = {sheet, fingerprint, prepared}
      }
      const {prepared} = current
      await prepared.submit()
      current = undefined
      return {sheet, status: 'published', address: prepared.address, error: ''}
    } catch (error) {
      if (error instanceof ChildAddressTaken) {
        current = undefined
        return errorReply('This address is taken. Choose another.', 'taken')
      }
      return errorReply(error instanceof Error ? error.message : 'Could not publish. Try again.', current ? 'retry' : 'error')
    }
  }
}
