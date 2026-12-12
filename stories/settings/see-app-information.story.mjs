export default {
  id: 'US-SET-03',
  title: 'See app information and copy debug details',
  story: 'mobile/user-workflows/settings/see-app-information',
  async run(t) {
    await t.step('Open About from Vault and settings in the Identity sheet', async () => {
      await t.tap('trail-identity')
      await t.tap('me-about')
      await t.see('me-about-screen')
      await t.expectText('me-about-seed', 'hyper.media')
    })
    await t.step('Copy debug info and see confirmation', async () => {
      await t.tap('me-about-copy')
      await t.expectText('me-about-copy-notice', 'Copied debug info')
    })
    t.pending('Turn on Developer tools and confirm Inspect appears only for a Seed page')
    t.pending('Copy details and retry after an unexpected screen failure')
  },
}
