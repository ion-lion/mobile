export default {
  id: 'US-AGENT-11',
  title: 'See an agent as its page',
  story: 'mobile/user-workflows/agents/see-an-agents-page',
  url: '/me/server',
  async run(t) {
    await t.step('Open the agent by its Seed address and read Home', async () => {
      await t.type('me-server-input', 'http://127.0.0.1:4790')
      await t.tap('me-server-connect')
      await t.tap('tab-read')
      await t.tap('open-site')
      await t.type('site-url', 'hm://z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB/agent-fixture')
      await t.tap('site-url-open')
      await t.expectText('doc-title', 'Reader agent fixture')
      await t.see('agent-page-spark')
      await t.see('code-block')
    })
    await t.step('Visit Sessions and People, then go back to Home', async () => {
      await t.tap('agent-page-tab-sessions')
      await t.gone('code-block')
      await t.tap('agent-page-tab-access')
      await t.tap('trail-back')
      await t.see('agent-page-tab-sessions')
      await t.tap('trail-back')
      await t.see('code-block')
    })
    t.pending('Open resource cards and the signing profile with a fully populated fixture')
    t.pending('Start a conversation and reopen a seeded session with an authorized identity')
    t.pending('Compare the Agents panel, Directory, Search and deep-link entry points')
  },
}
