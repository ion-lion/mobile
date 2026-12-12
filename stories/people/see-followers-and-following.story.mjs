// US-PEOPLE-02. Run against `bun tools/test-server/index.ts` with a fresh, signed-out app.
const profile = 'http://localhost:4790/hm/z6MktvG6kqNn52qjFnQNpZp731QrrY5hhKHLNu238b7QzaPK'

export default {
  id: 'US-PEOPLE-02',
  title: 'See who a person follows, who follows them and the spaces they joined',
  story: 'mobile/user-workflows/people/see-followers-and-following',
  async run(t) {
    await t.step('Open Followers at its own address without signing in', async () => {
      await t.tap('open-site')
      await t.type('site-url', `${profile}/:followers`)
      await t.tap('site-url-open')
      await t.expectText('author-list-title-0', 'Robin Fixture')
    })
    await t.step('Open a person from Following, then go back to the list', async () => {
      await t.tap('author-tab-following')
      await t.expectText('author-list-title-0', 'Ada Fixture')
      await t.tap('author-list-row-0')
      await t.expectText('author-name', 'Ada Fixture')
      await t.back()
      await t.expectText('author-list-title-0', 'Ada Fixture')
    })
    await t.step('Open a joined space and return to Spaces', async () => {
      await t.tap('author-tab-membership')
      await t.tap('author-list-row-0')
      await t.expectText('doc-title', 'Hypermedia')
      await t.expectText('block-0', 'Welcome to Hypermedia.')
      await t.back()
      await t.see('author-list-row-0')
      await t.tap('author-tab-profile')
      await t.see('author-home')
    })
  },
}

// The checked-in Contract is also directly runnable while the story runner is not in this repo.
// Pass web on a Linux lane; run ios only with a leased simulator selected by Exact.
if (import.meta.main) {
  const [platform = 'ios', ...flags] = Bun.argv.slice(2)
  if (platform !== 'web' && platform !== 'ios') throw new Error('Expected web or ios')
  const check = Bun.spawn([process.execPath, 'exact.mjs', 'test', platform, 'profile-lists.test.contract', ...flags], {
    cwd: new URL('../../', import.meta.url).pathname,
    stdout: 'inherit', stderr: 'inherit',
  })
  process.exit(await check.exited)
}
