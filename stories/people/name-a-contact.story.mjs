// Uses only the loopback fixture and its public test key. No hosted writes.
const fixture = 'http://localhost:4794'
const doc = '/d/hm%3A%2F%2Fz6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53%2Fglossary'
const phrase = 'legal winner thank year wave sausage worth useful legal winner thank yellow'

export default {
  id: 'US-PEOPLE-03',
  title: 'Give a person a contact name',
  story: 'mobile/user-workflows/people/name-a-contact',
  async run(t) {
    await t.step('Open a person’s profile with a throwaway identity', async () => {
      const reset = await fetch(`${fixture}/contact-fixture/reset`, {method: 'POST'})
      if (!reset.ok) throw new Error('Could not reset the local contact fixture')
      await t.tap('trail-identity')
      await t.tap('me-import')
      await t.type('me-import-text', phrase)
      await t.type('me-import-name', 'alice')
      await t.tap('me-import-save')
      await t.type('app', '/me/server')
      await t.type('me-server-input', fixture)
      await t.tap('me-server-connect')
      await t.back()
      await t.tap('me-done')
      await t.type('app', doc)
      await t.tap('doc-author-0')
      await t.expectText('author-name', 'Hypermedia')
    })
    await t.step('Read the public warning and save a contact name', async () => {
      await t.tap('author-name')
      await t.see('Contact names are published, not private. Leave blank to use the public name.')
      await t.type('contact-name-input', 'Exact friend')
      await t.tap('contact-name-save')
      await t.expectText('author-name', 'Exact friend')
      await t.expectText('author-public-name', 'Hypermedia')
    })
    await t.step('Reopen from Profile actions, rename, then confirm removal', async () => {
      await t.tap('profile-actions')
      await t.tap('edit-contact-name')
      await t.expectText('contact-name-input', 'Exact friend')
      await t.type('contact-name-input', 'Exact renamed')
      await t.tap('contact-name-save')
      await t.expectText('author-name', 'Exact renamed')
      await t.tap('author-name')
      await t.type('contact-name-input', ' ')
      await t.tap('contact-name-save')
      await t.tap('contact-name-remove-cancel')
      await t.see('contact-name-input')
      await t.tap('contact-name-save')
      await t.tap('contact-name-remove')
      await t.expectText('author-name', 'Hypermedia')
    })
  },
}
