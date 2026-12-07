// US-APPS-09. Loopback only; the public BIP39 test vector is not a real identity.
// No runner/helper imports: this checkout does not carry the shared story runner.
const ORIGIN = 'http://localhost:4790'
const OWNER = 'z6MkqqiSjqcT9NasDUXiymyB8kpgz6h3CNQaghGAoXsaYJ2f'
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PRIVATE_API = 'hosting-private-apiKey'
const PRIVATE_TOKEN = 'hosting-private-token'
const STOPPED = 'App not yet running'

async function control(t, body) {
  const response = await fetch(`${ORIGIN}/hosting-fixture/control`, {
    method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  })
  t.check(response.status === 200, `Local hosting fixture audit failed (${response.status})`)
}

function audit(t, running, privateConfigKeys, runs, stops, publishes, updates = 0) {
  return control(t, {expect: {running, privateConfigKeys, runs, stops, publishes, updates}})
}

async function reveal(t, target) {
  await t.see(target)
  await t.session.reveal((await t.session.find(target)).id)
  await t.settle()
}
async function tap(t, target) { await reveal(t, target); await t.tap(target) }
async function type(t, target, value) { await reveal(t, target); await t.type(target, value) }
async function waitFor(t, predicate, message) {
  const deadline = Date.now() + 15000
  do {
    await t.settle()
    if (await predicate()) return
    await t.pause(250)
  } while (Date.now() < deadline)
  t.check(false, message)
}
const find = (t, target) => t.session.find(target, false, true)
function waitText(t, target, matches) {
  return waitFor(t, async () => await find(t, target) && matches(await t.text(target)), `Unexpected text on ${target}`)
}
function enabled(t, target, value) {
  return waitFor(t, async () => {
    const node = await find(t, target)
    return node && !(node.props.disabled || node.props.accessibilityDisabled) === value
  }, `Unexpected enabled state on ${target}`)
}
async function blank(t, target) {
  t.check(await t.text(target) === '', `Private input ${target} must be empty`)
}
async function masked(t, target) {
  t.check(/^[•●*]+$/.test(await t.text(target)), `Private input ${target} must be masked`)
}
async function noHostingError(t) {
  t.check(!await find(t, 'hosting-error'), 'Hosting reported an error')
}

export default {
  id: 'US-APPS-09',
  title: 'Run or stop an app',
  story: 'mobile/user-workflows/apps/run-or-stop-an-app',
  async run(t) {
    await t.step('Connect the local fixture server and import the fixture owner', async () => {
      await t.session.op({op: 'prefer', faults: {fail: 'https:'}})
      await control(t, {reset: true})
      await control(t, {expect: {running: false, privateConfigKeys: [], runs: 0, stops: 0, checks: 0, publishes: 0}})
      await t.tap('tab-me')
      await tap(t, 'me-server')
      await type(t, 'me-server-input', ORIGIN)
      await tap(t, 'me-server-connect')
      await waitText(t, 'me-saved-0-host', (text) => text === 'localhost:4790')
      await t.back()
      await waitText(t, 'me-server-host', (text) => text === 'localhost:4790')
      await tap(t, 'me-import')
      await type(t, 'me-import-text', MNEMONIC)
      await t.expectText('me-import-status', '12 words, checksum OK.')
      await type(t, 'me-import-name', 'Hosting fixture owner')
      await tap(t, 'me-import-save')
      await waitText(t, 'me-current-name', (text) => text === 'Hosting fixture owner')
    })
    await t.step('Open the app and publish the required public region', async () => {
      await t.tap('tab-read')
      await t.session.type('app', '/d/' + encodeURIComponent(`${ORIGIN}/hm/${OWNER}/hosting-fixture`))
      await waitText(t, 'doc-title', (text) => text === 'Hosting fixture app')
      await tap(t, 'doc-settings')
      await waitText(t, 'hosting-status', (text) => text === STOPPED)
      await t.expectText('settings-missing-public', 'Public config: region')
      await t.expectText('settings-public-region', '')
      await enabled(t, 'hosting-open-run', false)
      await type(t, 'settings-public-region', 'north')
      await tap(t, 'settings-save-public')
      await waitText(t, 'settings-public-result', (text) => text === 'Public config saved')
      await enabled(t, 'hosting-open-run', true)
      await t.gone('settings-missing-public')
      await audit(t, false, [], 0, 0, 1)
    })
    await t.step('Check the server, enter both required private values, and run', async () => {
      await tap(t, 'hosting-open-run')
      await tap(t, 'hosting-check')
      await enabled(t, PRIVATE_API, true)
      await enabled(t, 'hosting-run-confirm', false)
      await type(t, PRIVATE_API, 'dummy-hosting-api-key')
      await masked(t, PRIVATE_API)
      await enabled(t, 'hosting-run-confirm', false)
      await type(t, PRIVATE_TOKEN, 'dummy-hosting-token')
      await masked(t, PRIVATE_TOKEN)
      await enabled(t, 'hosting-run-confirm', true)
      await noHostingError(t)
      await audit(t, false, [], 0, 0, 1)
      await tap(t, 'hosting-run-confirm')
      await waitText(t, 'hosting-status', (text) => /^Running on (?:http:\/\/)?localhost:4790(?:\/[^, ]*)?$/.test(text))
      await enabled(t, 'hosting-open-stop', true)
      await noHostingError(t)
      await audit(t, true, ['apiKey', 'token'], 1, 0, 1)
    })
    await t.step('Replace only the API key without running again', async () => {
      await tap(t, 'hosting-open-private')
      await t.expectText('hosting-private-set-apiKey', 'Set on the server')
      await t.expectText('hosting-private-set-token', 'Set on the server')
      await blank(t, PRIVATE_API)
      await blank(t, PRIVATE_TOKEN)
      await enabled(t, 'hosting-save-private', false)
      await type(t, PRIVATE_API, 'dummy-hosting-replacement')
      await masked(t, PRIVATE_API)
      await blank(t, PRIVATE_TOKEN)
      await tap(t, 'hosting-save-private')
      await t.gone(PRIVATE_API)
      await enabled(t, 'hosting-open-stop', true)
      await noHostingError(t)
      await audit(t, true, ['apiKey', 'token'], 1, 0, 1, 1)
    })
    await t.step('Confirm Stop and verify that both private keys are removed', async () => {
      await tap(t, 'hosting-open-stop')
      await audit(t, true, ['apiKey', 'token'], 1, 0, 1, 1)
      await tap(t, 'hosting-stop-confirm')
      await waitText(t, 'hosting-status', (text) => text === STOPPED)
      await enabled(t, 'hosting-open-run', true)
      await t.gone('hosting-open-private')
      await t.expectText('settings-public-region', 'north')
      await noHostingError(t)
      await audit(t, false, [], 1, 1, 1, 1)
    })
  },
}
