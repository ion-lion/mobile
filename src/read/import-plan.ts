import type {HMBlockNode} from '../crypto/types'

export type ImportTarget = {server: string; account: string; path: readonly string[]; signer: string}
export type ImportCandidate = {
  title: string
  blocks: HMBlockNode[]
  path: readonly string[]
  warnings?: readonly {message: string}[]
}
export type ImportOccupancy =
  | {kind: 'free'}
  | {kind: 'document'; version: string}
  | {kind: 'reserved'} // redirects, tombstones and other non-document occupants
export type ImportPort = {
  // Must verify current identity, key availability and write permission on the live parent.
  authorize(target: ImportTarget): Promise<boolean>
  inspect(target: ImportTarget, path: readonly string[], candidate?: ImportCandidate): Promise<ImportOccupancy>
  // The writer must enforce the expected base version and signer, not resolve them again.
  publish(target: ImportTarget, entry: PlannedImport): Promise<{address: string}>
}
export type PlannedImport = ImportCandidate & {
  destination: readonly string[]
  expectedVersion: string | null
}
export type ImportPlan = {
  target: ImportTarget
  ready: readonly PlannedImport[]
  skipped: readonly {title: string; path: readonly string[]; reason: string}[]
}

const reservedRoot = new Set(['assets', 'hm', 'api', 'favicon.ico', 'robots.txt'])
const segmentPattern = /^[a-z0-9][a-z0-9_-]*$/

async function requireAccess(target: ImportTarget, port: ImportPort) {
  if (!(await port.authorize(target))) throw new Error('The signing identity or destination permission changed.')
}

export async function previewImport(
  target: ImportTarget,
  candidates: readonly ImportCandidate[],
  policy: {source: 'file' | 'folder' | 'web' | 'wxr'; overwrite: boolean},
  port: Pick<ImportPort, 'authorize' | 'inspect'>,
): Promise<ImportPlan> {
  const destination = {...target, path: [...target.path]}
  const ready: PlannedImport[] = []
  const skipped: ImportPlan['skipped'][number][] = []
  const seen = new Set<string>()
  if (!destination.signer || !(await port.authorize(destination))) throw new Error('You cannot import to this page with the current identity.')
  for (const candidate of candidates) {
    const path = [...candidate.path]
    const skip = (reason: string) => skipped.push({title: candidate.title, path, reason})
    const first = path[0]
    const full = [...destination.path, ...path]
    if (!first || path.some((s) => !segmentPattern.test(s)) || (!destination.path.length && reservedRoot.has(first))) {
      skip('Invalid child address.')
      continue
    }
    const key = path.join('/')
    if (seen.has(key)) {
      skip('Another imported document uses this address.')
      continue
    }
    seen.add(key)
    const current = await port.inspect(destination, full, candidate)
    if (current.kind !== 'free' && !(current.kind === 'document' && current.version && policy.source === 'wxr' && policy.overwrite)) {
      skip('This address is already in use.')
      continue
    }
    ready.push({...candidate, path, destination: full, expectedVersion: current.kind === 'document' ? current.version : null})
  }
  return {target: destination, ready, skipped}
}

export type PublishedImport = {title: string; address: string}
export type ImportOutcome = {
  published: readonly PublishedImport[]
  failed?: {entry: PlannedImport; reason: string}
  unattempted: readonly PlannedImport[]
}

/** Run only after confirmation. Keep one instance per sheet/job to guard double taps. */
export function importJob(plan: ImportPlan, port: ImportPort) {
  let started = false
  return async (onProgress?: (completed: number, total: number) => void): Promise<ImportOutcome> => {
    if (started) throw new Error('This import has already started.')
    if (!plan.ready.length) throw new Error('There are no documents to import.')
    started = true
    const published: PublishedImport[] = []
    const report = () => onProgress?.(published.length, plan.ready.length)
    report()
    for (const [index, entry] of plan.ready.entries()) {
      try {
        await requireAccess(plan.target, port)
        const current = await port.inspect(plan.target, entry.destination, entry)
        if (entry.expectedVersion === null ? current.kind !== 'free' : current.kind !== 'document' || current.version !== entry.expectedVersion)
          throw new Error('This address changed since preview. Check the remaining documents and confirm again.')
        // Inspection is asynchronous: verify the active signer again before writing.
        await requireAccess(plan.target, port)
        const {address} = await port.publish(plan.target, entry)
        published.push({title: entry.title, address})
      } catch (error) {
        return {published, failed: {entry, reason: error instanceof Error ? error.message : 'Could not publish this document.'}, unattempted: plan.ready.slice(index + 1)}
      }
      report()
    }
    return {published, unattempted: []}
  }
}

/** Feed into a fresh preview. Retry does not inherit WordPress overwrite consent. */
export function remainingImports(outcome: ImportOutcome): readonly ImportCandidate[] {
  return outcome.failed ? [outcome.failed.entry, ...outcome.unattempted] : []
}
