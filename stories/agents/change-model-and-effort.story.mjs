// US-AGENT-18 Change my agent's model, reasoning and thoroughness.
// https://hyper.media/hm/z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK/mobile/user-workflows/agents/change-model-and-effort
// Driver contract: 3c43190:stories/lib.mjs. The harness is deliberately not vendored here.
// Fixture contract: /dev/seed-settings, test identity, mock-agent-1, openai-fixture and gpt-5.1.
// All writes go to the loopback fixture; no real identity, model call or provider secret.
export default {
  id: 'US-AGENT-18',
  title: "Change my agent's model, reasoning and thoroughness",
  story: 'mobile/user-workflows/agents/change-model-and-effort',
  url: '/agents-test',
  async run(t) {
    await t.step("Open my agent's Settings", async () => {
      const reset = await fetch('http://127.0.0.1:4790/dev/reset', {method: 'POST'})
      t.check(reset.ok, `Fixture reset failed (${reset.status})`)
      const seed = await fetch('http://127.0.0.1:4790/dev/seed-settings', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({role: 'writer'}),
      })
      t.check(seed.ok, `Settings fixture failed (${seed.status})`)
      await t.tap('agents-test-key')
      await t.tap('agent-mock-agent-1')
      await t.tap('agent-settings')
      await t.expectText('settings-server', /^Runs on 127\.0\.0\.1:/)
      await t.see('settings-model')
    })
    await t.step('Choose a provider and refresh its model list', async () => {
      await t.tap('settings-model')
      await t.tap('settings-provider-openai-fixture')
      await t.see('settings-pick-model-gpt-5.1')
      await t.tap('settings-models-refresh')
      await t.see('settings-pick-model-gpt-4o')
      await t.see('settings-pick-model-gpt-5.1')
    })
    await t.step('Choose the model; it saves immediately', async () => {
      await t.tap('settings-pick-model-gpt-5.1')
      await t.expectText('settings-saved', 'Saved')
      await t.expectText('settings-model-value', 'gpt-5.1')
      await t.gone('settings-save-error')
    })
    await t.step('Choose Medium reasoning', async () => {
      await t.tap('settings-reasoning')
      await t.see('settings-pick-reasoning-medium')
      await t.tap('settings-pick-reasoning-medium')
      await t.expectText('settings-saved', 'Saved')
      await t.expectText('settings-reasoning-value', 'Medium')
      await t.gone('settings-save-error')
    })
    await t.step('Choose Deep thoroughness', async () => {
      await t.tap('settings-thoroughness')
      await t.see('settings-pick-thoroughness-quick')
      await t.see('settings-pick-thoroughness-normal')
      await t.see('settings-pick-thoroughness-deep')
      await t.tap('settings-pick-thoroughness-deep')
      await t.expectText('settings-saved', 'Saved')
      await t.expectText('settings-thoroughness-value', 'Deep')
      await t.gone('settings-save-error')
    })
    await t.step('Reopen Settings and confirm the saved values', async () => {
      await t.tap('agents-settings-close')
      await t.tap('agent-settings')
      await t.expectText('settings-model-value', 'gpt-5.1')
      await t.expectText('settings-reasoning-value', 'Medium')
      await t.expectText('settings-thoroughness-value', 'Deep')
    })
    await t.step('The next conversation turn uses the chosen model', async () => {
      await t.tap('agents-settings-close')
      await t.tap('session-mock-session')
      await t.see('agents-composer')
      await t.expectText('agents-chat-model', /gpt-5\.1/)
      await t.type('agents-composer', 'Use the updated model for this turn.')
      await t.tap('agents-send')
      await t.see('message-mock-session-18')
      const turn = await fetch('http://127.0.0.1:4790/dev/assert-turn-model', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({session: 'mock-session', provider: 'openai-fixture', model: 'gpt-5.1'}),
      })
      t.check(turn.ok, 'The fixture did not receive the next turn with the selected model')
    })
  },
}
