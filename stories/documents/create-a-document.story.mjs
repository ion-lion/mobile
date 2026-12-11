import {fileURLToPath} from 'node:url'

// Use the public fixture key on loopback only. The isolated Seed service may override
// the server and parent; it must serve a fresh "Creation fixture" owned by that key.
const server = new URL(process.env.SEED_CREATION_STORY_SERVER ?? 'http://127.0.0.1:4790')
if (server.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(server.hostname)) {
  throw new Error('US-DOC-01 requires an isolated loopback server')
}
const parent = process.env.SEED_CREATION_STORY_PARENT ?? 'hm://z6MkhMSRCyK9KkAzTmzTKSfuNMaEuYZUJacWmbqiHYkCQgSW/create-document-fixture'
const photo = (field) => fileURLToPath(new URL(`./fixtures/creation-${field}.png`, import.meta.url))
const phrase = 'legal winner thank year wave sausage worth useful legal winner thank yellow'

export default {
  id: 'US-DOC-01',
  title: 'Create a document',
  story: 'mobile/user-workflows/documents/create-a-document',
  async run(t) {
    await t.step('Set up the isolated writing identity', async () => {
      if (!process.env.SEED_CREATION_STORY_SERVER) {
        const reset = await fetch(new URL('/creation-fixture/reset', server), {method: 'POST'})
        t.check(reset.ok, 'Could not reset the creation fixture')
      }
      await t.tap('trail-identity')
      await t.tap('me-server')
      await t.type('me-server-input', server.origin)
      await t.tap('me-server-connect')
      await t.back()
      await t.tap('me-import')
      await t.type('me-import-text', phrase)
      await t.tap('me-import-save')
      await t.tap('me-done')
    })
    await t.step('Open New from Page details on the writable fixture', async () => {
      await t.tap('open-site')
      await t.type('site-url', parent)
      await t.tap('site-url-open')
      await t.expectText('doc-title', 'Creation fixture')
      await t.tap('trail-address')
      await t.tap('page-details-new')
    })
    await t.step('Choose Document and enter its title and summary', async () => {
      await t.tap('new-child-document')
      await t.type('creation-title', 'Trip plan')
      await t.type('creation-summary', 'Notes for the trip.')
      await t.see('creation-icon')
      await t.see('creation-cover')
    })
    await t.step('Choose an icon and cover', async () => {
      // The runner answers the actual picker request with known image bytes.
      await t.tap('creation-icon')
      await t.session.type('@pick', `${photo('icon')}\n`)
      await t.expectText('creation-icon', 'Change icon')
      await t.tap('creation-cover')
      await t.session.type('@pick', `${photo('cover')}\n`)
      await t.expectText('creation-cover', 'Change cover image')
    })
    await t.step('Check and change the last part of the address', async () => {
      await t.tap('creation-edit-address')
      await t.type('creation-address-input', 'bad!')
      await t.see('creation-address-invalid')
      await t.type('creation-address-input', 'next-trip')
      await t.expectText('creation-address', `${parent}/next-trip`)
    })
    await t.step('Keep the draft, then reopen it from Me → Drafts', async () => {
      await t.tap('creation-cancel')
      await t.tap('creation-keep')
      await t.gone('creation-keep')
      await t.tap('trail-identity')
      await t.tap('me-current')
      await t.tap('me-identity-drafts')
      await t.expectText('drafts-document-0-title', 'Trip plan')
      await t.tap('drafts-document-0')
      await t.expectText('creation-icon', 'Change icon')
      await t.expectText('creation-cover', 'Change cover image')
      await t.expectText('creation-address', `${parent}/next-trip`)
    })
    await t.step('Publish and return to the updated parent', async () => {
      await t.tap('creation-publish')
      await t.expectText('doc-title', 'Trip plan')
      await t.expectText('doc-empty', 'This page is empty.')
      await t.expectText('doc-summary', 'Notes for the trip.')
      await t.see('doc-icon')
      await t.see('doc-cover')
      await t.tap('trail-back')
      await t.expectText('doc-title', 'Creation fixture')
      await t.see('child-0')
    })
    await t.step('Publish an empty collection from In this space', async () => {
      await t.tap('doc-new')
      await t.tap('new-child-collection')
      await t.type('creation-title', 'Next trip')
      await t.see('creation-address-taken')
      await t.type('creation-title', 'Trips')
      await t.see('creation-address')
      await t.tap('creation-publish')
      await t.expectText('doc-title', 'Trips')
      await t.expectText('query-empty', 'No documents yet.')
    })
    await t.step('Discard an unpublished draft from Drafts', async () => {
      await t.tap('trail-back')
      await t.tap('doc-new')
      await t.tap('new-child-document')
      await t.type('creation-title', 'Scratch page')
      await t.tap('creation-cancel')
      await t.tap('creation-keep')
      await t.gone('creation-keep')
      await t.tap('trail-identity')
      await t.tap('me-current')
      await t.tap('me-identity-drafts')
      await t.expectText('drafts-document-0-title', 'Scratch page')
      await t.tap('drafts-document-0-discard')
      await t.tap('drafts-discard-confirm')
      await t.expectText('drafts-empty', 'No drafts yet')
    })
  },
}
