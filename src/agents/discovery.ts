/** Keep slow or unavailable endpoints from consuming an unbounded number of requests. */
export async function mapServers<T, U>(items: T[], run: (item: T) => Promise<U>): Promise<U[]> {
  const results: U[] = []
  let next = 0
  await Promise.all(Array.from({length: Math.min(4, items.length)}, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index])
    }
  }))
  return results
}

/** Legacy local IDs have no space. A versionless HM agent ID names exactly one space. */
export function agentSpace(id: string): string {
  return /^hm:\/\/([^/#?]+)\/.+/.exec(id)?.[1] ?? ''
}

import {normalizeAgentServerUrl} from './envelope'

export function mountedAgents(uid: string, results: unknown) {
  if (!uid || !Array.isArray(results)) return []
  return results.flatMap((row) => {
    if (row?.metadata?.type !== 'hm://hyper.media/agent' || typeof row.metadata.agentServerUrl !== 'string' ||
      [2, 'PRIVATE', 'RESOURCE_VISIBILITY_PRIVATE'].includes(row.visibility)) return []
    const path = row.path ?? row.id?.path
    if (row.id?.uid !== uid || !Array.isArray(path) || path.length === 0 ||
      !path.every((segment) => typeof segment === 'string' && /^[^/?#]+$/.test(segment))) return []
    try {
      return [{host: normalizeAgentServerUrl(row.metadata.agentServerUrl), id: `hm://${uid}/${path.join('/')}`}]
    } catch {
      return []
    }
  })
}
