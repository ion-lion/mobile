import {encode} from '../crypto/cbor'
import {normalizeAgentServerUrl} from './envelope'

const AGENT_TYPE = 'hm://hyper.media/agent'

function serverKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value.trim())
    if (url.search || url.hash) return
    return normalizeAgentServerUrl(value)
  } catch {
    return undefined
  }
}

/** Query only the caller's existing reader endpoint. Mount metadata is never a network destination. */
export async function discoverAskAgentIds(readServer: string, spaceUid: string, agentServer: string): Promise<string[]> {
  const configured = serverKey(agentServer)
  if (!readServer || !spaceUid || !configured) return []

  const endpoint = `${readServer.replace(/\/+$/, '')}/api/QueryDocuments`
  const filter = {
    and: {
      filters: [
        {spaceMatch: {space: spaceUid}},
        {comparison: {key: 'type', operator: 'EQUAL', value: {stringValue: AGENT_TYPE}}},
        {exists: {key: 'agentServerUrl'}},
      ],
    },
  }
  const ids = new Set<string>()
  const tokens = new Set<string>()
  let pageToken = ''
  do {
    // Unlike the reader's GET endpoints, this RPC takes CBOR protobuf JSON and returns plain JSON.
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {Accept: 'application/json', 'Content-Type': 'application/cbor'},
      body: encode({
        filter,
        sort: [{attribute: 'BUILTIN_SORT_ATTRIBUTE_PATH'}],
        pageSize: 100,
        ...(pageToken ? {pageToken} : {}),
      }) as BodyInit,
      exactTimeout: 15000,
      redirect: 'error',
    } as RequestInit)
    if (!response.ok) throw new Error(`Agent discovery failed: HTTP ${response.status}.`)
    const page = await response.json()
    if (
      !page ||
      typeof page !== 'object' ||
      Array.isArray(page) ||
      (page.documents !== undefined && !Array.isArray(page.documents)) ||
      (page.nextPageToken !== undefined && typeof page.nextPageToken !== 'string')
    )
      throw new Error('Invalid QueryDocuments response.')

    for (const doc of page.documents ?? []) {
      if (
        doc?.account !== spaceUid ||
        doc.metadata?.type !== AGENT_TYPE ||
        serverKey(doc.metadata.agentServerUrl) !== configured
      )
        continue
      // Like Seed's site-agent discovery, exclude the home document: mounts live below it.
      const path = doc.path
      if (typeof path !== 'string' || !/^\/(?:[^/?#%\\\s]+\/)*[^/?#%\\\s]+$/.test(path)) continue
      if (path.split('/').some((part) => part === '.' || part === '..')) continue
      ids.add(`hm://${spaceUid}${path}`)
    }
    pageToken = page.nextPageToken ?? ''
    if (pageToken && tokens.has(pageToken)) throw new Error('Repeated QueryDocuments page token.')
    if (pageToken) tokens.add(pageToken)
  } while (pageToken)
  return [...ids].sort()
}
