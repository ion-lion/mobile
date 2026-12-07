// US-APPS-10 Fill in settings and secrets.
// Fixture-only: the public zero-entropy BIP39 vector is NOT a usable identity.
// No runner/helper imports: main does not yet carry tools/stories or stories/lib.mjs.
const ORIGIN = 'http://localhost:4790'
const OWNER = 'z6MkqqiSjqcT9NasDUXiymyB8kpgz6h3CNQaghGAoXsaYJ2f'
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const DUMMY = 'dummy-not-a-credential'

async function control(t, kind, options) {
  const response = await fetch(`${ORIGIN}/settings-fixture/control`, {
    method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({kind, ...options}),
  })
  // Never include a response body or private value in recorded errors.
  t.check(response.status === 200, `Local ${kind} fixture audit failed (${response.status})`)
}
const counts = (publishes, privateAttempts, privateWrites) => ({publishes, privateAttempts, privateWrites, unexpectedActions: 0})

async function reveal(t, target) {
  await t.see(target)
  await t.session.reveal((await t.session.find(target)).id)
  await t.settle()
}
async function tap(t, target) { await reveal(t, target); await t.tap(target) }
async function type(t, target, value) { await reveal(t, target); await t.type(target, value) }
async function waitText(t, target, expected) {
  const deadline = Date.now() + 15000
  do {
    await t.settle()
    if (await t.session.find(target, false, true) && await t.text(target) === expected) return
    await t.pause(250)
  } while (Date.now() < deadline)
  t.check(false, `Expected saved status on ${target}`)
}
async function enabled(t, target, value) {
  const deadline = Date.now() + 15000
  do {
    await t.settle()
    const node = await t.session.find(target, false, true)
    if (node && !Boolean(node.props.disabled) === value) return
    await t.pause(250)
  } while (Date.now() < deadline)
  t.check(false, `Unexpected enabled state on ${target}`)
}
async function privateBlank(t) {
  t.check(await t.text('settings-private-apiKey') === '', 'Private entry should be empty')
}
async function privateMasked(t) {
  const value = await t.text('settings-private-apiKey')
  t.check(value.length > 0 && /^[•●*]+$/.test(value), 'Private entry must be masked')
}
async function openFixture(t, kind) {
  // Same reader route as the reading samples, not direct settings-state injection.
  await t.session.type('app', '/d/' + encodeURIComponent(`${ORIGIN}/hm/${OWNER}/settings-${kind}`))
  await t.settle()
  await waitText(t, 'doc-title', `Forecast settings ${kind}`)
  await tap(t, 'doc-settings')
  await waitText(t, 'settings-title', kind === 'app' ? 'App settings' : 'Agent settings')
  await t.see('settings-public-region')
  await t.see('settings-private-apiKey')
  await enabled(t, 'settings-public-region', true)
  await enabled(t, 'settings-private-apiKey', true)
}

export default {
  id: 'US-APPS-10',
  title: 'Fill in settings and secrets',
  story: 'mobile/user-workflows/apps/fill-in-settings-and-secrets',
  async run(t) {
    await t.step('Choose the local trusted server before importing a dummy identity', async () => {
      // Defense in depth: even incidental public reads must not leave this run.
      await t.session.op({op: 'prefer', faults: {fail: 'https:'}})
      await control(t, 'app', {reset: true, refusePrivate: true})
      await control(t, 'agent', {reset: true})
      await t.tap('tab-me')
      await tap(t, 'me-server')
      await type(t, 'me-server-input', ORIGIN)
      await tap(t, 'me-server-connect')
      await waitText(t, 'me-saved-0-host', 'localhost:4790')
      await t.back()
      await waitText(t, 'me-server-host', 'localhost:4790')
      await tap(t, 'me-import')
      await type(t, 'me-import-text', MNEMONIC)
      await t.expectText('me-import-status', '12 words, checksum OK.')
      await type(t, 'me-import-name', 'Settings fixture owner')
      await tap(t, 'me-import-save')
      await waitText(t, 'me-current-name', 'Settings fixture owner')
    })
    await t.step('Open the app publication and see required public and private fields', async () => {
      await t.tap('tab-read')
      await openFixture(t, 'app')
      await t.expectText('settings-missing-public', 'Public config: region')
      await t.expectText('settings-missing-private', 'Private config: apiKey')
      await enabled(t, 'settings-save-public', false)
      await enabled(t, 'settings-save-private', false)
    })
    await t.step('Publish the public value without sending the private draft', async () => {
      await type(t, 'settings-public-region', 'north')
      await type(t, 'settings-private-apiKey', DUMMY)
      await privateMasked(t)
      await tap(t, 'settings-save-public')
      await waitText(t, 'settings-public-result', 'Public config saved')
      await enabled(t, 'settings-save-private', true)
      await t.gone('settings-missing-public')
      await privateMasked(t)
      await control(t, 'app', {expect: counts(1, 0, 0)})
    })
    await t.step('A refused private save keeps the masked entry and offers Retry', async () => {
      await tap(t, 'settings-save-private')
      await waitText(t, 'settings-private-result', 'The private update was not confirmed. Reload settings before trying again.')
      await waitText(t, 'settings-save-private', 'Retry private save')
      await enabled(t, 'settings-save-private', true)
      await privateMasked(t)
      await t.expectText('settings-missing-private', 'Private config: apiKey')
      await control(t, 'app', {expect: counts(1, 1, 0)})
    })
    await t.step('Retry sends only the private patch; success clears the entry', async () => {
      await tap(t, 'settings-save-private')
      await waitText(t, 'settings-private-result', 'Private config updated')
      await waitText(t, 'settings-private-status-apiKey', 'Set on the server')
      await enabled(t, 'settings-save-private', false)
      await privateBlank(t)
      await t.gone('settings-missing-private')
      await control(t, 'app', {expect: counts(1, 2, 1)})
    })
    await t.step('Reopen: public value persists, private status has no returned value', async () => {
      await tap(t, 'settings-done')
      await t.gone('settings-list')
      await tap(t, 'doc-settings')
      await waitText(t, 'settings-public-region', 'north')
      await waitText(t, 'settings-private-status-apiKey', 'Set on the server')
      await privateBlank(t)
      await control(t, 'app', {expect: counts(1, 2, 1)})
      await tap(t, 'settings-done')
    })
    await t.step('The agent groups its tool settings and secrets; Keep editing retains drafts', async () => {
      await openFixture(t, 'agent')
      await t.expectText('settings-missing-public', 'Tool settings: region')
      await t.expectText('settings-missing-private', 'Tool secrets: apiKey')
      await type(t, 'settings-public-region', 'north')
      await type(t, 'settings-private-apiKey', DUMMY)
      await tap(t, 'settings-done')
      await t.tap('settings-keep-editing')
      await enabled(t, 'settings-save-public', true)
      await enabled(t, 'settings-save-private', true)
      await privateMasked(t)
    })
    await t.step('Discard both agent drafts; reopening shows missing values and no writes', async () => {
      await tap(t, 'settings-done')
      await t.tap('settings-discard-edits')
      await t.gone('settings-list')
      await tap(t, 'doc-settings')
      await waitText(t, 'settings-missing-public', 'Tool settings: region')
      await waitText(t, 'settings-missing-private', 'Tool secrets: apiKey')
      t.check(await t.text('settings-public-region') === '', 'Discarded public draft must be empty')
      await privateBlank(t)
      await enabled(t, 'settings-save-public', false)
      await enabled(t, 'settings-save-private', false)
      await control(t, 'agent', {expect: counts(0, 0, 0)})
      await tap(t, 'settings-done')
    })
  },
}
