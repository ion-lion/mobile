import {decode} from '../../src/crypto/cbor'

type Row = {path: string[]; metadata: {name: string}}

/** Read-only QueryDocuments wire shape used by the directory, including the opaque cursor. */
export async function directoryPage(request: Request, rowsBySpace: ReadonlyMap<string, Row[]>) {
  if (request.headers.get('Content-Type') !== 'application/cbor') throw new Error('Expected CBOR')
  const input = decode(new Uint8Array(await request.arrayBuffer())) as any
  const [space, search] = input.filter.and.filters
  const uid = space.spaceMatch.space
  const rows = rowsBySpace.get(uid)
  if (!rows || input.sort[0].attribute !== 'BUILTIN_SORT_ATTRIBUTE_PATH')
    throw new Error('Unexpected directory scope or sort')
  if (!Number.isInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > 100)
    throw new Error('Invalid directory page size')
  const offset = input.pageToken ? Number(input.pageToken.slice(5)) : 0
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset && input.pageToken !== `page-${offset}`))
    throw new Error('Invalid directory cursor')
  const term = search?.or.filters[0].stringMatch.value
  const matches = rows
    .filter((row) => !term || !row.metadata.name || row.metadata.name.toLowerCase().includes(term))
    .sort((a, b) => a.path.join('/').localeCompare(b.path.join('/')))
  const documents = matches.slice(offset, offset + input.pageSize).map((row) => ({
    ...row,
    account: uid,
    path: '/' + row.path.join('/'),
  }))
  const next = offset + documents.length
  return {
    ...(documents.length ? {documents} : {}),
    ...(next < matches.length ? {nextPageToken: `page-${next}`} : {}),
  }
}
