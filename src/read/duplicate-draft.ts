import {sameVersion} from './revision-cid'
import {api} from './client'
import {documentAddress, writerCapability, type DocumentAddress} from './republish'

/** Payload for the shared unpublished draft surface, not a document publication request. */
export async function loadDuplicateDraft(server: string, signer: string, source: DocumentAddress, revision: string, request = api) {
  if (!signer || !source.path.length || !revision) throw new Error('Choose a writable document and a displayed revision.')
  const id = documentAddress(source)
  const [response] = await Promise.all([
    request(server, 'Resource', {id: `${id}?v=${encodeURIComponent(revision)}`}),
    writerCapability(server, signer, source, request),
  ])
  const path = response?.id?.path
  const doc = response?.document
  if (response?.type !== 'document' || response.id?.uid !== source.uid || !Array.isArray(path) ||
      path.length !== source.path.length || !source.path.every((p, i) => p === path[i]) ||
      doc?.account !== source.uid || doc.path !== `/${source.path.join('/')}` || !sameVersion(revision, doc.version) ||
      !Array.isArray(doc.content) || !doc.metadata || typeof doc.metadata !== 'object' || Array.isArray(doc.metadata)) {
    throw new Error('Could not load the exact document to duplicate.')
  }
  // Normalize the wire enum, never silently downgrade a draft's privacy.
  const rawVisibility = doc.visibility
  const visibility = ['PRIVATE', 'RESOURCE_VISIBILITY_PRIVATE', 2].includes(rawVisibility) ? 'PRIVATE' :
    ['PUBLIC', 'RESOURCE_VISIBILITY_PUBLIC', 1].includes(rawVisibility) ? 'PUBLIC' : null
  if (!visibility) throw new Error('The original document’s visibility could not be verified.')
  const originalTitle = typeof doc.metadata.name === 'string' && doc.metadata.name ? doc.metadata.name : 'Untitled'
  return {
    signer, server, kind: 'document' as const,
    parent: {account: source.uid, path: source.path.slice(0, -1)},
    title: `${originalTitle} Copy`,
    metadata: {...doc.metadata, name: `${originalTitle} Copy`},
    content: doc.content,
    visibility,
  }
}
