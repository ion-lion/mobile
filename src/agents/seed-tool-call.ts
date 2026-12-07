import {parseSeedAddress} from '../read/address'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function toolAddress(value: unknown) {
  if (typeof value !== 'string' || !value.trim().startsWith('hm://')) return
  const parsed = parseSeedAddress(value.trim())
  if (parsed.kind !== 'seed' || !['publication', 'resource'].includes(parsed.target.kind) || !parsed.target.path.length) return
  return parsed
}

function returnedFiles(value: unknown): string[] {
  const stack = [value]
  const files: string[] = []
  while (stack.length) {
    const entry = stack.pop()
    if (Array.isArray(entry)) {
      for (let i = entry.length - 1; i >= 0; i--) stack.push(entry[i])
      continue
    }
    const file = record(entry)
    if (!file) continue
    const keys = Object.keys(file)
    const location =
      (typeof file.attachment === 'string' && /^attachment:.+/.test(file.attachment)) ||
      (typeof file.path === 'string' && /^~\/memory\/.+/.test(file.path))
    if (keys.length === 4 && location && typeof file.name === 'string' && file.name &&
        typeof file.mimeType === 'string' && typeof file.size === 'number' && file.size >= 0) {
      files.push(file.name)
    } else {
      for (let i = keys.length - 1; i >= 0; i--) stack.push(file[keys[i]!])
    }
  }
  return files
}

/** Seed dispatch is `call` with a document in its dedicated tool argument, not an arbitrary URL.
 * Only the matching result's verb receipt can identify a persisted run. */
export function seedToolCall(verb: string, input: unknown, result: unknown, failed: boolean) {
  if (verb !== 'call') return
  const args = record(input)
  const requested = toolAddress(args?.tool)
  if (!requested) return
  const receipt = failed ? undefined : record(result)
  const hasRun = typeof receipt?.callId === 'string' && receipt.callId.trim() !== ''
  const resolved = (hasRun ? toolAddress(receipt?.toolId) : undefined) ?? requested
  const base = resolved.requested.split(/[?#]/, 1)[0]!.replace(/\/+$/, '')
  const version = hasRun && typeof receipt?.toolVersion === 'string' ? receipt.toolVersion : ''
  return {
    title: resolved.target.path.at(-1) || 'Seed tool',
    toolUrl: version ? `${base}?v=${encodeURIComponent(version)}` : resolved.requested,
    runUrl: hasRun ? `${base}/:call/${encodeURIComponent(receipt!.callId as string)}` : '',
    input: args?.input,
    output: receipt?.result,
    files: returnedFiles(receipt?.result),
  }
}
