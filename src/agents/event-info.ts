import type {Wire} from './model'

export function recordedValue(value: unknown): string {
  if (value === undefined) return 'Not recorded'
  if (value === '') return '(Empty)'
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

export function eventInfo(event: Wire, result?: Wire, part?: Wire) {
  const call = part ?? event
  const tool = !!part || event.type.startsWith('tool_')
  const pick = (...values: unknown[]) => values.find((v) => v !== undefined)
  const error = pick(result?.error, call.error)
  const output = pick(error, result?.output, call.output, call.rawOutput, call.result)
  const done = !!result || output !== undefined || event.type === 'tool_result' || call.isError === true
  const meta = {...event.meta, ...part?.meta, ...result?.meta}
  const actor = call.actor ?? event.actor ?? result?.actor ?? (event.role === 'user' ? 'user' : 'agent')
  const stats = actor === 'user'
    ? [['Sending account', meta.accountId], ['Signed by', meta.signerId]]
    : [['Model', meta.model], ['Provider', meta.provider], ['Duration', typeof meta.durationMs === 'number' ? `${meta.durationMs} ms` : undefined], ['Input tokens', meta.usage?.input], ['Output tokens', meta.usage?.output]]
  return {
    source: recordedValue(tool ? pick(call.input, call.args) : pick(event.rawMarkdown, typeof event.content === 'string' ? event.content : undefined)),
    context: Array.isArray(event.contextLines) ? event.contextLines.filter((line: unknown) => typeof line === 'string').join('\n') : '',
    output: tool ? (done ? recordedValue(output) : 'Waiting for output…') : '',
    failed: error !== undefined || call.isError === true,
    actor,
    account: typeof meta.accountId === 'string' ? meta.accountId : '',
    details: stats.map(([label, value]) => ({label: String(label), value: recordedValue(value)})),
  }
}
