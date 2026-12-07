export default {
  id: 'US-AGENT-24',
  title: 'Browse my agent’s memory',
  story: 'mobile/user-workflows/agents/browse-agent-memory',
  url: '/agents-test',
  async run(t) {
    await t.step('Open Memory on the signed agent page', async () => {
      await t.tap('agents-test-key')
      await t.tap('tab-me')
      await t.tap('me-server')
      await t.type('me-server-input', 'http://127.0.0.1:4790')
      await t.tap('me-server-connect')
      await t.tap('tab-read')
      await t.tap('open-site')
      await t.type('site-url', 'hm://z6MkfzKMhF9k1oPaQsShWAg8xJzbWf5kaZgn1MkeZvhcAsmB/agent-fixture')
      await t.tap('site-url-open')
      await t.tap('agent-page-tab-memory')
      await t.see('agents-memory-row-notes')
    })
    await t.step('Open a folder and read a text file, then go back', async () => {
      await t.tap('agents-memory-row-notes')
      await t.tap('agents-memory-row-hello.txt')
      await t.expectText('agents-memory-text', 'Hello world')
      await t.tap('trail-back')
      await t.see('agents-memory-row-hello.txt')
    })
    t.pending('Open a file from a tool card and return to the same card')
    t.pending('Preview media, show folder totals and use native sharing')
    t.pending('Add, edit, revert, publish and delete with server-enforced permissions and conflict checks')
  },
}
