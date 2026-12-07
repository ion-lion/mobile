import {api} from './client'

export type ChildKind = 'document' | 'collection'
export type ChildDestination = {account: string; path: string[]}

// Match Seed desktop's pathNameify for generated segments; never normalize a manual edit.
export function childSlug(title: string): string {
  return title.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[–—]/g, '-').replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
}

const reservedRootPaths = new Set(['assets', 'favicon.ico', 'robots.txt', 'hm', 'api'])

export function childDestination(parent: ChildDestination, title: string, manual: string | null): ChildDestination | null {
  const segment = manual ?? childSlug(title)
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(segment) || (!parent.path.length && reservedRootPaths.has(segment))) return null
  return {account: parent.account, path: [...parent.path, segment]}
}

export function childAddress(destination: ChildDestination): string {
  return `hm://${destination.account}${destination.path.map((segment) => `/${encodeURIComponent(segment)}`).join('')}`
}

/** A preflight only: a free Resource is not a reservation or authorization to publish. */
export async function checkChildAddress(server: string, destination: ChildDestination, request = api) {
  const candidate = childAddress(destination)
  const result = await request(server, 'Resource', {id: candidate})
  // Match the requested resource, not a redirect target, alias or stale result.
  const id = result?.id
  if (id?.uid !== destination.account || !Array.isArray(id.path) || id.path.length !== destination.path.length ||
      !destination.path.every((segment, index) => id.path[index] === segment)) {
    throw new Error('The server did not confirm this address.')
  }
  switch (result.type) {
    case 'not-found': return {candidate, status: 'free' as const}
    case 'document':
    case 'redirect':
    case 'tombstone': return {candidate, status: 'taken' as const}
    default: throw new Error('Could not check this address. Try again.')
  }
}

/** Desktop collections are documents with a top-level self-query, not a metadata type. */
export function collectionQueryBlock(id: string, destination: ChildDestination) {
  return {
    id,
    type: 'Query' as const,
    attributes: {
      style: 'Table',
      columnCount: 3,
      banner: false,
      query: {
        includes: [{space: destination.account, path: destination.path.join('/'), mode: 'Children' as const}],
        sort: [{term: 'updated' as const, reverse: true}],
      },
    },
  }
}
