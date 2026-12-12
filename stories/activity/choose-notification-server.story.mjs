// US-ACT-06 — run with a throwaway identity selected and no saved override.
export default {
  id: 'US-ACT-06',
  title: 'Choose my notification server',
  story: 'mobile/user-workflows/activity/choose-notification-server',
  async run(t) {
    const openSettings = async () => {
      await t.tap('activity-settings')
      await t.see('activity-settings-email')
      await t.see('activity-settings-host')
      await t.tap('activity-settings-server')
      await t.see('activity-server-current')
      await t.see('activity-server-default')
    }
    await t.step('Open the Notification server setting', async () => {
      await t.tap('start-inbox')
      await openSettings()
    })
    await t.step('Keep an invalid edit, then recover with a verified HTTPS service', async () => {
      await t.type('activity-server-input', 'http://dev.hyper.media')
      await t.tap('activity-server-save')
      await t.expectText('activity-server-error', 'Use an https:// server URL.')
      await t.type('activity-server-input', 'https://dev.hyper.media/hm/api/notify')
      await t.tap('activity-server-save')
      await t.expectText('activity-server-saved', 'Notification server saved')
    })
    await t.step('Clear the override to use the default', async () => {
      await openSettings()
      await t.expectText('activity-server-current', 'Current URL: https://dev.hyper.media/hm/api/notify')
      await t.type('activity-server-input', '')
      await t.tap('activity-server-save')
      await t.expectText('activity-server-saved', 'Notification server saved')
      await openSettings()
      await t.expectText('activity-server-current', 'Current URL: https://hyper.media/hm/api/notify')
    })
  },
}
