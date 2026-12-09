import {describe, expect, test} from 'bun:test'
import {
  changeTriggerActionMode,
  editTriggerInput,
  openTriggerAction,
  parseTriggerInput,
  prepareTriggerAction,
  publishedTriggerActionSummary,
  triggerInputHelp,
} from '../action'

const tool = 'hm://z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK/tools/example'
const published = {tool, input: {text: '$event.payload.message', nested: {a: true}}, message: ''}

describe('Then signed-action projection', () => {
  test('apps only call tools; empty tool mode cannot publish', () => {
    const draft = openTriggerAction('app', {tool: null, message: 'legacy body'})
    expect(changeTriggerActionMode(draft, 'session')).toBe(draft)
    expect(draft.mode).toBe('tool')
    expect(prepareTriggerAction(draft)).toEqual({ok: false, error: 'Choose a tool…'})
  })

  test('starting a session stores the body and clears the tool and input', () => {
    const draft = changeTriggerActionMode(openTriggerAction('agent', published), 'session')
    expect(draft.lastValidInput).toBeNull()
    expect(prepareTriggerAction({...draft, message: 'Keep **this** markdown.'})).toEqual({
      ok: true, message: 'Keep **this** markdown.', attributes: {tool: null, input: null},
    })
  })

  test('calling a tool clears the body and only projects action attributes', () => {
    const base = {tool: null, message: 'old session', source: {type: 'activity'}, enabled: false, name: 'Example'}
    const switched = changeTriggerActionMode(openTriggerAction('agent', base), 'tool')
    const ready = prepareTriggerAction({...switched, tool})
    expect(ready).toEqual({ok: true, message: '', attributes: {tool, input: null}})
    expect(base).toEqual({tool: null, message: 'old session', source: {type: 'activity'}, enabled: false, name: 'Example'})
  })

  test('immediate Publish validates current raw text even if the last staged value is good', () => {
    const draft = openTriggerAction('agent', published)
    const invalid = editTriggerInput(draft, '{"text":')
    expect(invalid.inputText).toBe('{"text":')
    expect(invalid.lastValidInput).toEqual(published.input)
    expect(prepareTriggerAction({...draft, inputText: invalid.inputText})).toEqual({
      ok: false, error: 'Not valid JSON yet: the draft keeps the last valid input.',
    })
    expect(prepareTriggerAction(editTriggerInput(invalid, '{"text":"fixed"}'))).toEqual({
      ok: true, message: '', attributes: {tool, input: {text: 'fixed'}},
    })
  })

  test('lists at any depth are rejected and blank input explicitly clears it', () => {
    const draft = openTriggerAction('app', published)
    for (const text of ['[]', '{"nested":{"many":[1]}}']) {
      const edited = editTriggerInput(draft, text)
      expect(edited.inputError).toBe('Lists are not supported in the input here: use a map, like {"a": true, "b": true}.')
      expect(edited.lastValidInput).toEqual(published.input)
      expect(prepareTriggerAction(edited).ok).toBe(false)
    }
    expect(prepareTriggerAction(editTriggerInput(draft, ' \n '))).toEqual({
      ok: true, message: '', attributes: {tool, input: null},
    })
    expect(parseTriggerInput('false')).toEqual({ok: true, value: false})
    expect(parseTriggerInput('1e999')).toMatchObject({ok: false})
  })

  test('reopen restores the confirmed action, including a tool the picker could not resolve', () => {
    const draft = openTriggerAction('agent', published)
    expect(changeTriggerActionMode(draft, 'session').tool).toBeNull()
    expect(openTriggerAction('agent', published)).toEqual(draft)
    expect(publishedTriggerActionSummary('agent', published)).toBe(`calls ${tool}`)
    expect(publishedTriggerActionSummary('agent', published, 'Example')).toBe('calls Example')
    expect(publishedTriggerActionSummary('agent', {tool: null, message: 'Hello'})).toBe('starts a session')
    expect(publishedTriggerActionSummary('agent', {tool: null, message: ''})).toBe('No action configured')
  })

  test('When changes help without changing the input or its event tokens', () => {
    const draft = openTriggerAction('app', published)
    expect(triggerInputHelp(null)).toBe(triggerInputHelp('schedule'))
    expect(triggerInputHelp('webhook')).toContain('$event.payload is the posted JSON')
    expect(triggerInputHelp('activity')).toContain('$event.<field>')
    expect(prepareTriggerAction(draft)).toEqual({ok: true, message: '', attributes: {tool, input: published.input}})
  })
})
