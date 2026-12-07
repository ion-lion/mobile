// US-AGENT-26. Disposable owner key and two loopback services; no hosted identity or agent is modified.
const site = 'http://localhost:4790'
const control = 'http://127.0.0.1:4790'
const owner = 'hm://z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z'
async function post(route, body = {}) {
  const res = await fetch(control + route, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${route} (${res.status}): ${await res.text()}`)
}
async function verify(path, title, label, writes, updates, deleted = false) {
  await post('/mount-fixture/check', {path, title, writes, deleted})
  await post('/dev/mount-check', {path, label, listed: !deleted, updates, deletes: Number(deleted)})
}
async function open(t, path, title) {
  await t.tap('open-site')
  await t.type('site-url', owner + path)
  await t.tap('site-url-open')
  await t.expectText('doc-title', title)
}
async function menu(t, op) {
  await t.tap('page-details')
  await t.tap(`agent-page-${op}`)
}

export default {
  id: 'US-AGENT-26',
  title: 'Rename or delete an agent',
  story: 'mobile/user-workflows/agents/rename-or-delete-an-agent',
  url: '/me/server',
  async run(t) {
    await t.step('Open the disposable owner’s dedicated agent', async () => {
      await post('/mount-fixture/reset')
      await post('/dev/mount-reset')
      await t.type('me-server-input', site)
      await t.tap('me-server-connect')
      await t.back()
      await t.tap('me-import')
      await t.type('me-import-text', '{"keyB64":"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc"}')
      await t.type('me-import-name', 'mount-owner')
      await t.tap('me-import-save')
      await t.expectText('me-current-name', 'Mount fixture owner')
      await t.tap('me-agent-server')
      await t.type('agents-server-input', 'http://127.0.0.1:3068')
      await t.tap('agents-server-save')
      await t.tap('tab-read')
      await open(t, '/mount-dedicated', 'Dedicated fixture')
    })
    await t.step('Review which account changes, then dismiss the rename', async () => {
      await menu(t, 'rename')
      await t.expectText('agent-mount-helper', "The agent's account is renamed to match.")
      await t.type('agent-mount-name', 'Discard this name')
      await t.tap('agent-mount-cancel')
      await t.expectText('doc-title', 'Dedicated fixture')
      await verify('/mount-dedicated', 'Dedicated fixture', 'Dedicated fixture', 0, 0)
    })
    await t.step('Rename the agent and its dedicated signing account', async () => {
      await menu(t, 'rename')
      await t.see('agent-mount-helper')
      await t.type('agent-mount-name', 'Dedicated renamed')
      await t.tap('agent-mount-save')
      await t.expectText('agent-mount-status', 'Agent renamed')
      await t.expectText('doc-title', 'Dedicated renamed')
      await verify('/mount-dedicated', 'Dedicated renamed', 'Dedicated renamed', 1, 1)
    })
    await t.step('Rename another agent without changing its shared account', async () => {
      await t.tap('trail-back')
      await open(t, '/mount-shared', 'Shared fixture')
      await menu(t, 'rename')
      await t.expectText('agent-mount-helper', 'This agent shares its account with other agents, so the account keeps its name.')
      await t.type('agent-mount-name', 'Shared renamed')
      await t.tap('agent-mount-save')
      await t.expectText('agent-mount-status', 'Agent renamed')
      await t.expectText('doc-title', 'Shared renamed')
      await verify('/mount-shared', 'Shared renamed', 'Shared fixture', 1, 0)
    })
    await t.step('Cancel deletion and keep the page and agent', async () => {
      await menu(t, 'delete')
      await t.see('agent-mount-delete-confirm')
      await t.tap('agent-mount-delete-cancel')
      await t.expectText('doc-title', 'Shared renamed')
      await verify('/mount-shared', 'Shared renamed', 'Shared fixture', 1, 0)
    })
    await t.step('Confirm deletion and return to the owning space', async () => {
      await menu(t, 'delete')
      await t.tap('agent-mount-delete-confirm')
      await t.expectText('agent-mount-status', 'Agent deleted')
      await verify('/mount-shared', 'Shared renamed', 'Shared fixture', 2, 0, true)
      await verify('/mount-dedicated', 'Dedicated renamed', 'Dedicated renamed', 1, 1)
    })
  },
}
