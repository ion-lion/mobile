// The signed trigger stores the action's message as its body and only tool/input as attributes.
// Keep this projection separate from When, enablement, and the signed publish operation.
export type TriggerHost = 'app' | 'agent'
export type TriggerSourceKind = 'schedule' | 'webhook' | 'activity' | null
export type TriggerActionMode = 'tool' | 'session'
type InputValue = null | boolean | number | string | {[key: string]: InputValue}
type ActionAttributes = {tool: string | null; input: InputValue}
export type TriggerActionDraft = Readonly<{
  host: TriggerHost
  mode: TriggerActionMode
  message: string
  tool: string | null
  inputText: string
  lastValidInput: InputValue
  inputError: string | null
}>

type ValidInput = {ok: true; value: InputValue}
type InvalidInput = {ok: false; error: string}
const invalidJSON = 'Not valid JSON yet: the draft keeps the last valid input.'
const listsUnsupported = 'Lists are not supported in the input here: use a map, like {"a": true, "b": true}.'

export function parseTriggerInput(text: string): ValidInput | InvalidInput {
  if (!text.trim()) return {ok: true, value: null}
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return {ok: false, error: invalidJSON}
  }
  // Attribute maps are flattened by the signed publisher. Neither a top-level nor a nested
  // list is editable here. Walk iteratively so a deep paste does not overflow the JS stack.
  const pending = [value]
  while (pending.length) {
    const node = pending.pop()
    if (Array.isArray(node)) return {ok: false, error: listsUnsupported}
    if (typeof node === 'number' && !Number.isFinite(node)) return {ok: false, error: invalidJSON}
    if (node !== null && typeof node === 'object') {
      for (const child of Object.values(node)) pending.push(child)
    }
  }
  return {ok: true, value: value as InputValue}
}

// Open or discard against the actual published revision, never against a staged action.
export function openTriggerAction(
  host: TriggerHost,
  published: {tool: string | null; input?: unknown; message: string},
): TriggerActionDraft {
  const mode = host === 'app' || published.tool ? 'tool' : 'session'
  const inputText = mode === 'tool' && published.input != null ? (JSON.stringify(published.input, null, 2) ?? '') : ''
  const input = parseTriggerInput(inputText)
  return {
    host,
    mode,
    message: mode === 'session' ? published.message : '',
    tool: mode === 'tool' ? published.tool : null,
    inputText,
    lastValidInput: input.ok ? input.value : null,
    inputError: input.ok ? null : input.error,
  }
}

export function changeTriggerActionMode(draft: TriggerActionDraft, mode: TriggerActionMode): TriggerActionDraft {
  if (draft.mode === mode || (draft.host === 'app' && mode === 'session')) return draft
  return {...openTriggerAction(draft.host, {tool: null, message: ''}), mode}
}

export function editTriggerInput(draft: TriggerActionDraft, inputText: string): TriggerActionDraft {
  if (draft.mode !== 'tool') return draft
  const input = parseTriggerInput(inputText)
  return input.ok
    ? {...draft, inputText, lastValidInput: input.value, inputError: null}
    : {...draft, inputText, inputError: input.error}
}

/** Validates the current field text rather than the last staged value. Null means clear the field. */
export function prepareTriggerAction(
  draft: TriggerActionDraft,
): {ok: true; attributes: ActionAttributes; message: string} | InvalidInput {
  if (draft.mode === 'session') {
    if (draft.host !== 'agent') return {ok: false, error: 'Only agents can start a session.'}
    return {ok: true, attributes: {tool: null, input: null}, message: draft.message}
  }
  const input = parseTriggerInput(draft.inputText)
  if (!input.ok) return input
  if (!draft.tool) return {ok: false, error: 'Choose a tool…'}
  return {ok: true, attributes: {tool: draft.tool, input: input.value}, message: ''}
}

export function triggerInputHelp(source: TriggerSourceKind): string {
  if (source === 'webhook') return '$event.payload is the posted JSON. Leave it empty to pass the whole event.'
  if (source === 'activity') return '$event and $event.<field> are filled from what happened. Leave it empty to pass the whole event.'
  return 'Input for the tool, as JSON (optional).'
}

export function publishedTriggerActionSummary(
  host: TriggerHost,
  published: {tool: string | null; message: string},
  resolvedToolName?: string,
): string {
  if (published.tool) return `calls ${resolvedToolName || published.tool}`
  if (host === 'agent' && published.message.trim()) return 'starts a session'
  return 'No action configured'
}
