/** Existing home history required by the shared home document blob builder. */
export type HomeHistory = {genesis: string; version: string; depth: number; generation: number}

/** Resolve the displayed generation's heads and depth; incomplete history must never create a new home. */
export function homeHistory(document: any, history: any): HomeHistory {
  const genesis = document?.genesis
  const generation = Number(document?.generationInfo?.generation)
  const version = history?.latestVersion
  if (!genesis || !Number.isSafeInteger(generation) || generation < 0 || !version || version !== document.version) {
    throw new Error('The home document changed while loading. Try saving again.')
  }
  const changes = new Map<string, string[]>()
  for (const c of history.changes ?? []) {
    if (typeof c.id !== 'string' || !Array.isArray(c.deps) || c.deps.some((d: unknown) => typeof d !== 'string')) {
      throw new Error('The server returned incomplete home document history.')
    }
    changes.set(c.id, c.deps)
  }
  if (changes.get(genesis)?.length !== 0) throw new Error('The home document genesis is missing from its history.')
  const depths = new Map<string, number>([[genesis, 0]])
  const children = new Map<string, string[]>()
  const remaining = new Map<string, number>()
  for (const [id, deps] of changes) {
    remaining.set(id, deps.length)
    for (const dep of deps) {
      const next = children.get(dep) ?? []
      next.push(id)
      children.set(dep, next)
    }
  }
  // Linear traversal accepts newest-first histories without recursion or quadratic work on Hermes.
  const queue = [genesis]
  for (let index = 0; index < queue.length; index++) {
    const parent = queue[index]!
    for (const child of children.get(parent) ?? []) {
      depths.set(child, Math.max(depths.get(child) ?? 0, depths.get(parent)! + 1))
      const left = remaining.get(child)! - 1
      remaining.set(child, left)
      if (left === 0) queue.push(child)
    }
  }
  if (queue.length !== changes.size) throw new Error('The server returned incomplete home document history.')
  const heads = version.split('.')
  if (heads.some((head: string) => !depths.has(head)))
    throw new Error('The home document heads are missing from its history.')
  return {genesis, version, depth: Math.max(...heads.map((head: string) => depths.get(head)!)), generation}
}
