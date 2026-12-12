// US-ID-11 — use a throwaway identity; no hosted sign-in or publishing.
export default {
  id: 'US-ID-11',
  title: 'See the spaces my identity is signed in to',
  story: 'mobile/user-workflows/identity/see-where-i-am-signed-in',
  async run(t) {
    await t.step('Open Connected spaces for my identity', async () => {
      await t.tap('trail-identity')
      await t.tap('me-import')
      await t.type('me-import-text', JSON.stringify({keyB64: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc'}))
      await t.tap('me-import-save')
      await t.tap('me-current')
      await t.tap('me-connected-spaces')
      await t.expectText('me-spaces-empty', 'No spaces connected')
    })
  },
}
