import type {Wire} from './model'

export type ToolField = {key: string; label: string; kind: string; hint: string}
const field = (key: string, label: string, kind = 'text', hint = ''): ToolField => ({key, label, kind, hint})
const query = field('query', 'Query')
// Desktop's grant picker and apps/protocol/src/tool-registry.ts are the source of these fields.
// Keep raw input available so a newly extended server contract can still be used.
const definitions = [
  {id: 'read', label: 'Read', mark: 'book', fields: [field('address', 'Address')]},
  {id: 'write', label: 'Write', mark: 'edit', fields: [field('address', 'Address'), field('content', 'Content', 'multiline'), field('options', 'Options JSON (optional)', 'json', '{"name": "My Doc"}')]},
  {id: 'search', label: 'Search', mark: 'search', fields: [query, field('accountUid', 'Account (optional)'), field('includeBody', 'Include body (optional)', 'boolean', 'true or false'), field('contextSize', 'Context size (optional)', 'number'), field('searchType', 'Search type (optional)', 'text', 'keyword, semantic or hybrid'), field('pageSize', 'Page size (optional)', 'number')]},
  {id: 'web_search', label: 'Web search', mark: 'search', fields: [query, field('count', 'Count (optional)', 'number'), field('category', 'Category (optional)', 'text', 'general or news'), field('timeRange', 'Time range (optional)', 'text', 'day, week, month or year'), field('language', 'Language (optional)')]},
  {id: 'execute', label: 'Execute code', mark: 'terminal', fields: [field('description', 'Description'), field('runtime', 'Runtime', 'text', 'Use a runtime offered by this server'), field('code', 'Code', 'multiline'), field('timeout_secs', 'Timeout seconds (optional)', 'number')]},
]

export function canRunManualTools(agent: Wire, viewer: string): boolean {
  return !!viewer && (agent.accessRole === 'owner' || agent.accessRole === 'writer' ||
    (agent.accessRole == null && agent.account === viewer))
}

export function manualTools(agent: Wire, health: Wire, viewer: string) {
  if (!canRunManualTools(agent, viewer)) return []
  const grants = new Set(agent.definition?.tools ?? ['search', 'web_search', 'execute'])
  if (grants.has('execute_code')) grants.add('execute')
  return definitions.filter(({id}) => id === 'read' || id === 'write' || (grants.has(id) && (
    id === 'search' || id === 'web_search' && health.webTools?.search !== false ||
    id === 'execute' && health.codeExec === true
  )))
  // Browser is intentionally absent: InvokeSessionTool has no interactive browser bridge.
}

export class ToolInputError extends Error {
  constructor(readonly field: string, message: string) { super(message) }
}
function parse(text: string, key: string, message: string): unknown {
  try { return JSON.parse(text) } catch { throw new ToolInputError(key, message) }
}

export function manualToolAction(sessionId: string, tool: string, entries: {key: string; value: string}[], raw: boolean) {
  const definition = definitions.find(({id}) => id === tool)
  if (!definition) throw new ToolInputError('', 'Choose a tool from the current list.')
  const values = new Map(entries.map(({key, value}) => [key, value]))
  const address = values.get('address')?.trim()
  let input: unknown
  let verb = tool
  if (tool === 'read' || tool === 'write') {
    if (!address) throw new ToolInputError('address', 'Enter an address.')
    const args: Record<string, unknown> = {address}
    if (tool === 'write') {
      if (values.has('content')) args.content = values.get('content')
      const options = values.get('options')
      if (options?.trim()) args.options = parse(options, 'options', 'Options must be valid JSON')
    }
    input = args
  } else {
    verb = 'call'
    const args: Record<string, unknown> = {}
    if (!raw) for (const f of definition.fields) {
      const value = values.get(f.key)
      if (value === undefined) continue
      if (f.kind === 'number' || f.kind === 'boolean') {
        if (!value.trim()) continue
        const normalized = value.trim()
        if (f.kind === 'number' && Number.isFinite(Number(normalized))) args[f.key] = Number(normalized)
        else if (f.kind === 'boolean' && (normalized === 'true' || normalized === 'false')) args[f.key] = normalized === 'true'
        else throw new ToolInputError(f.key, `${f.label}: enter ${f.kind === 'number' ? 'a number' : 'true or false'}.`)
      } else args[f.key] = value
    }
    input = {tool, input: raw ? parse(values.get('input') ?? '{}', 'input', 'Input must be valid JSON') : args}
  }
  return {_: 'InvokeSessionTool', sessionId, verb, input, continueAgent: false}
}

export const contractMiss = (output: unknown): boolean =>
  output !== null && typeof output === 'object' && ('contract' in output || 'validationErrors' in output)
