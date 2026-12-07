// Run on a disposable install against the combined test server and its agents mock.
const owner = 'z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z'
const candidate = 'z6MkiqzFtpX6mvoCBP6h2zAZkziagtwwC1sf1YEacysxUskL'
const writer = 'z6MkiyprBRT7xXPeTZbhuapQLkG7BDNLY9FJ8MZtjjy9yYPk'
const confirm = async (t, control) => {
  await t.tap(control)
  await t.tap('agents-people-confirm-apply')
}

export default {
  id: 'US-AGENT-22',
  title: 'Share my agent',
  story: 'mobile/user-workflows/agents/share-my-agent',
  url: '/me/server',
  async run(t) {
    await t.step('Open People as the synthetic agent owner', async () => {
      const res = await fetch('http://127.0.0.1:4790/dev/reset', {method: 'POST'})
      if (!res.ok) throw new Error(`Could not reset the local agents mock: ${res.status}`)
      await t.type('me-server-input', 'http://localhost:4790')
      await t.tap('me-server-connect')
      await t.expectText('me-saved-0-host', 'localhost:4790')
      await t.back()
      await t.tap('me-import')
      await t.type('me-import-text', '{"keyB64":"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc"}')
      await t.type('me-import-name', 'people-owner')
      await t.tap('me-import-save')
      await t.see('me-current')
      await t.tap('me-agent-server')
      await t.type('agents-server-input', 'http://127.0.0.1:3068')
      await t.tap('agents-server-save')
      await t.tap('tab-read')
      await t.tap('open-site')
      await t.type('site-url', `hm://${owner}/people-fixture`)
      await t.tap('site-url-open')
      await t.expectText('doc-title', 'People fixture')
      await t.tap('agent-page-tab-access')
      await t.see(`agents-people-row-${owner}`)
    })
    await t.step('Invite a reader and cancel the pending invitation', async () => {
      await t.tap('agents-people-invite')
      await t.type('agents-people-search', 'Aster')
      await t.tap(`agents-people-match-${candidate}`)
      await t.expectText('agents-people-selected', 'Aster Reed')
      await t.tap('agents-people-send')
      await t.see(`agents-people-pending-${candidate}`)
      await confirm(t, `agents-people-cancel-${candidate}`)
      await t.expectText('agents-people-note', 'Invitation canceled')
      await t.gone(`agents-people-row-${candidate}`)
    })
    await t.step('Enable public reading and chat, then make the agent private again', async () => {
      await confirm(t, 'agents-people-public-access')
      await t.expectText('agents-people-note', 'Public access updated')
      await confirm(t, 'agents-people-public-chat')
      await t.expectText('agents-people-note', 'Public chat updated')
      await confirm(t, 'agents-people-public-access')
      await t.expectText('agents-people-note', 'Public access updated')
    })
    await t.step('Change an accepted editor to a reader, then remove them', async () => {
      await confirm(t, `agents-people-role-${writer}`)
      await t.expectText('agents-people-note', 'Role changed')
      await confirm(t, `agents-people-remove-${writer}`)
      await t.expectText('agents-people-note', 'Member removed')
      await t.gone(`agents-people-row-${writer}`)
    })
  },
}
