// US-ACT-05 — public Activity, separate from the personal Inbox.
export default {
  id: 'US-ACT-05',
  title: 'Follow what happens in a space or a document',
  story: 'mobile/user-workflows/activity/follow-space-activity',
  async run(t) {
    await t.step('Open Activity for a space and for a single document', async () => {
      await t.tap('open-site')
      await t.type('site-url', 'hm://z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK')
      await t.tap('site-url-open')
      await t.tap('trail-address')
      await t.see('space-activity')
      await t.tap('space-activity')
      await t.see('scoped-event-0')
      await t.expectText('scoped-title', 'Seed Mobile · Space')
      await t.tap('scoped-back')
      await t.tap('trail-address')
      await t.tap('document-activity')
      await t.see('scoped-event-0')
      await t.expectText('scoped-title', 'Seed Mobile · Document')
    })
    await t.step('Choose only document updates', async () => {
      await t.tap('scoped-filter-Comments')
      await t.tap('scoped-filter-Citations')
      await t.tap('scoped-filter-Updates')
      await t.see('scoped-event-0')
    })
    await t.step('Open a published version and return to the feed', async () => {
      await t.tap('scoped-event-0')
      await t.expectText('doc-title', 'Seed Mobile')
      await t.tap('scoped-event-back')
      await t.see('scoped-event-0')
      await t.tap('scoped-bookmark')
    })
  },
}
