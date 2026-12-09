// US-APPS-13. Public throwaway identity from tool-run.test.contract.
const origin = 'http://127.0.0.1:4790'
const account = 'z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z'
const url = `${origin}/hm/${account}/tool-run-fixture/hello`
const text = {type: 'hm://hyper.media/string'}
const field = name => JSON.stringify({type: 'hm://hyper.media/struct', properties: {[name]: {required: false, value: text}}})
const dirty = 'Unpublished changes'
const clean = 'No unpublished changes'

export default {
  id: 'US-APPS-13',
  title: "Change a tool's definition",
  story: 'mobile/user-workflows/apps/edit-a-tools-definition',
  env: {EXACT_AGENT_EPOCH: '2026-01-01T12:00:00Z', EXACT_AGENT_FAIL_FETCH: 'https:'},
  async run(t) {
    await t.step('Open the fixture tool as its writer', async () => {
      const reset = await fetch(`${origin}/tool-run-fixture/reset`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'})
      t.check(reset.ok && (await reset.json()).ok, 'Could not reset the loopback fixture')
      await t.tap('open-site')
      await t.type('site-url', url)
      await t.tap('site-url-open')
      await t.see('tool-run-heading')
      await t.tap('trail-identity')
      await t.tap('me-import')
      await t.type('me-import-text', '{"keyB64":"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc"}')
      await t.tap('me-import-save')
      await t.tap('tab-read')
      await t.expectText('tool-draft-signer', `Publish signed as ${account}`)
      await t.expectText('tool-draft-status', clean)
    })
    await t.step('Rename the tool and explain what it does', async () => {
      await t.type('tool-draft-name', 'Friendly hello')
      await t.type('tool-draft-description', 'Returns a friendly greeting.')
      await t.expectText('tool-draft-status', dirty)
    })
    await t.step('Define an optional input and a text result', async () => {
      await t.tap('tool-draft-definition')
      await t.type('tool-draft-input-schema', field('recipient'))
      await t.type('tool-draft-output-schema', JSON.stringify(text))
    })
    await t.step('Change the greeting in index.ts', async () => {
      await t.type('tool-draft-source', 'export default () => "Hello from the draft"')
    })
    await t.step('Declare a public setting and a private field', async () => {
      await t.tap('tool-draft-config')
      await t.type('tool-draft-public-config-schema', field('prefix'))
      await t.type('tool-draft-private-config-schema', field('token'))
      await t.tap('tool-draft-config-done')
      await t.gone('tool-draft-config-sheet')
    })
    await t.step('Leave the page and return to the draft', async () => {
      await t.tap('trail-identity')
      await t.tap('tab-read')
      await t.expectText('tool-draft-status', dirty)
      await t.expectText('tool-run', 'Run draft test')
    })
    await t.step('Try the draft before publishing', async () => {
      await t.tap('tool-run')
      await t.expectText('tool-result', /^Succeeded\b/)
      await t.see('tool-output')
      await t.expectText('tool-draft-status', dirty)
    })
    await t.step('Publish as the fixture writer', async () => {
      await t.tap('tool-draft-publish')
      await t.gone('tool-draft-publish')
      await t.expectText('tool-draft-status', clean)
    })
    await t.step('Discard a later edit without publishing it', async () => {
      await t.type('tool-draft-description', 'Temporary description')
      await t.tap('tool-draft-discard')
      await t.tap('tool-draft-discard-confirm')
      await t.expectText('tool-draft-status', clean)
      await t.gone('tool-draft-discard')
    })
  },
}
