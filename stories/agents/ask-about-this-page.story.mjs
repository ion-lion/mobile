// US-AGENT-13 — Ask my agent about the page I am reading.
export default {
  id: 'US-AGENT-13',
  title: 'Ask my agent about the page I am reading',
  story: 'mobile/user-workflows/agents/ask-about-this-page',
  url: '/agents-test',
  async run(t) {
    await t.step('Open a reading page', async () => {
      await t.tap('agents-test-key')
      await t.see('agent-mock-agent-1')
      await t.tap('tab-read')
      await t.tap('open-site')
      await t.type('site-url', 'http://127.0.0.1:4790/activity/hm/api/config')
      await t.tap('site-url-browse')
      await t.see('web-origin')
    })
    await t.step('Choose the agent and review the page context', async () => {
      await t.tap('trail-ask')
      await t.tap('ask-agent-mock-agent-1')
      await t.see('agents-page-context-chip')
    })
    await t.step('Send the question and return to the page', async () => {
      await t.type('agents-composer', 'What is this page about?')
      await t.tap('agents-send')
      await t.gone('agents-page-context-chip')
      await t.tap('agents-context-back')
      await t.see('web-origin')
    })
  },
}
