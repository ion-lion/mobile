// Synthetic identities and two independent loopback runtimes; no live publications.
const gateway = `http://127.0.0.1:${process.env.PORT ?? '4790'}`
const primary = process.env.SEED_AGENTS_MOCK ?? 'http://127.0.0.1:3068'
const alternate = process.env.SEED_AGENTS_MOCK_ALT ?? 'http://127.0.0.1:3069'
const mockAgent = 'hm://fixture/mock-agent-1'
const space = 'z6MkhMSRCyK9KkAzTmzTKSfuNMaEuYZUJacWmbqiHYkCQgSW'

async function fixture(path, body = {}) {
  const response = await fetch(`${gateway}${path}`, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`Fixture ${path} returned ${response.status}: ${await response.text()}`)
}

export default {
  id: 'US-AGENT-28',
  title: 'Use agents and apps on more than one server',
  story: 'mobile/user-workflows/agents/choose-a-server-per-agent',
  async run(t) {
    await fixture('/dev/reset')
    await fixture('/dev/alternate/reset')
    await fixture('/app-publication-fixture/start')
    try {
      await t.step('Open a disposable space with two runtime servers available', async () => {
        await t.tap('trail-identity')
        await t.tap('me-server')
        await t.type('me-server-input', gateway)
        await t.tap('me-server-connect')
        await t.back()
        await t.tap('me-agents')
        await t.tap('agents-server')
        await t.type('agents-server-input', primary)
        await t.tap('agents-server-save')
        await t.back()
        await t.tap('me-import')
        await t.type('me-import-text', 'legal winner thank year wave sausage worth useful legal winner thank yellow')
        await t.tap('me-import-save')
        await t.tap('me-done')
        await t.tap('open-site')
        await t.type('site-url', `${gateway}/hm/${space}/projects`)
        await t.tap('site-url-open')
        await t.expectText('doc-title', 'Projects')
      })
      await t.step('Choose another server and publish an app in this space', async () => {
        await t.tap('trail-address')
        await t.tap('details-new')
        await t.tap('details-new-app')
        await t.type('new-app-name', 'Details app')
        await t.type('new-app-description', 'Fixture description')
        await t.tap('new-app-change')
        await t.tap('runtime-server-another')
        await t.type('runtime-server-url', 'not a URL')
        await t.tap('runtime-server-save')
        await t.expectText('runtime-server-error', 'Use an http:// or https:// server URL.')
        await t.type('runtime-server-url', `${alternate}/`)
        await t.tap('runtime-server-save')
        await t.expectText('new-app-runtime', alternate)
        await t.expectText('new-app-name', 'Details app')
        await t.tap('new-app-submit')
        await t.expectText('doc-title', 'Details app')
        await fixture('/app-publication-fixture/assert', {path: '/projects/details-app'})
      })
      await t.step('Choose the remembered server for a new agent', async () => {
        await t.tap('trail-ask')
        await t.tap('agents-new')
        await t.type('agents-create-name', 'Alternate assistant')
        await t.tap('agents-target-change')
        await t.tap(`runtime-server-choice-${alternate}`)
        await t.expectText('agents-target-value', alternate)
        await t.tap('agents-create-save')
        await t.expectText('agent-title', 'Alternate assistant')
        await t.back()
        await t.see(`agent-${mockAgent}`)
        await t.tap(`agent-${alternate}-${mockAgent}`)
        await t.expectText('agent-title', 'Alternate mock')
        await t.tap('session-mock-session')
        await t.back()
        await t.back()
      })
      await t.step('Retry and then stop only the server that is not reachable', async () => {
        await fixture('/dev/alternate/offline')
        // Reopening the panel starts a fresh health check.
        await t.tap('agents-done')
        await t.tap('trail-ask')
        await t.see(`agent-${mockAgent}`)
        await t.tap(`agents-retry-${alternate}`)
        await t.tap(`agents-stop-${alternate}`)
        await t.tap('agents-done')
        await fixture('/dev/alternate/reset')
        await t.tap('trail-ask')
        await t.see(`agent-${mockAgent}`)
        await fixture('/dev/alternate/discovery', {expected: 0})
      })
    } finally {
      await fixture('/dev/alternate/reset')
      await fixture('/app-publication-fixture/stop')
    }
  },
}
