export default {
  id: 'US-ID-12',
  title: 'Get started on a fresh install',
  story: 'mobile/user-workflows/identity/get-started',
  async run(t) {
    await t.step('Open Start and find a space without signing in', async () => {
      await t.see('start-welcome')
      await t.tap('start-welcome-search')
      await t.expectText('search-title', 'Search and go')
      await t.tap('open-site-cancel')
      await t.see('start-welcome')
    })
    await t.step('Find import and vault choices', async () => {
      await t.tap('start-welcome-identity')
      await t.see('me-import')
      await t.see('me-welcome-connect-vault')
      await t.tap('me-done')
    })
    await t.pending('Create an identity and continue to Create my space (US-SPACE-01)')
    await t.step('Just browse without an identity', async () => {
      await t.tap('start-welcome-dismiss')
      await t.see('bookmarks-grid-title')
    })
  },
}
