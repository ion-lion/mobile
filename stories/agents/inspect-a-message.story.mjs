export default {
  id: 'US-AGENT-15',
  title: 'Inspect a message',
  story: 'mobile/user-workflows/agents/inspect-a-message',
  url: '/agents-test',
  async run(t) {
    const fixture = await fetch(new URL('/dev/parity', process.env.SEED_AGENTS_MOCK ?? 'http://127.0.0.1:3068'), {method: 'POST'})
    if (!fixture.ok) throw new Error('Could not prepare the synthetic inspection conversation')
    await t.tap('agents-test-key')
    await t.tap('agent-hm://z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53/mock-agent-1')
    await t.tap('session-parity-inspection')
    await t.step('Touch and hold a message', async () => {
      await t.see('message-parity-inspection-1')
      await t.session.tap('message-parity-inspection-1', {contextmenu: true})
      await t.see('agents-row-info')
    })
    await t.step('Read the recorded Markdown and page context', async () => {
      await t.tap('agents-row-info')
      await t.see('agents-info-source')
      await t.see('agents-info-context')
    })
    await t.step('Copy a link to this row', async () => {
      await t.tap('agents-info-copy')
      await t.see('agents-info-copied')
      await t.tap('agents-info-done')
    })
    await t.step('Open the link and return to the exact message', async () => {
      await t.session.type('app', '/hm/z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53/mock-agent-1/:session/parity-inspection#event=parity-inspection-1')
      await t.see('agents-event-found')
      await t.see('message-parity-inspection-1')
    })
    await t.step('Inspect what a tool received and returned', async () => {
      await t.tap('info-parity-inspection-2')
      await t.see('agents-info-source')
      await t.see('agents-info-output')
    })
  },
}
