// Run only in a disposable simulator configured for the loopback creation fixture,
// with its public test-vector identity imported and the fixture reset.
export default {
  id: 'US-DOC-01',
  title: 'Create a document',
  story: 'mobile/user-workflows/documents/create-a-document',
  async run(t) {
    await t.step('Open New from Page details on the writable fixture', async () => {
      await t.tap('open-site')
      await t.type('site-url', 'hm://z6MkhMSRCyK9KkAzTmzTKSfuNMaEuYZUJacWmbqiHYkCQgSW/create-document-fixture')
      await t.tap('site-url-open')
      await t.expectText('doc-title', 'Creation fixture')
      await t.tap('page-details')
      await t.tap('page-details-new')
    })
    await t.step('Choose Document and enter its title and summary', async () => {
      await t.tap('new-child-document')
      await t.type('creation-title', 'Trip plan')
      await t.type('creation-summary', 'Notes for the trip.')
      await t.see('creation-icon')
      await t.see('creation-cover')
    })
    await t.pending('Select an icon and cover from the simulator photo library and verify the published images')
    await t.step('Check and change the last part of the address', async () => {
      await t.tap('creation-edit-address')
      await t.type('creation-address-input', 'next-trip')
      await t.expectText('creation-address', 'hm://z6MkhMSRCyK9KkAzTmzTKSfuNMaEuYZUJacWmbqiHYkCQgSW/create-document-fixture/next-trip')
    })
    await t.step('Publish and return to the updated parent', async () => {
      await t.tap('creation-publish')
      await t.expectText('doc-title', 'Trip plan')
      await t.expectText('doc-empty', 'This page is empty.')
      await t.tap('trail-back')
      await t.expectText('doc-title', 'Creation fixture')
      await t.see('child-0')
    })
    await t.step('Publish an empty collection from In this space', async () => {
      await t.tap('doc-new')
      await t.tap('new-child-collection')
      await t.type('creation-title', 'Trips')
      await t.see('creation-address')
      await t.tap('creation-publish')
      await t.expectText('doc-title', 'Trips')
      await t.expectText('query-empty', 'No documents yet.')
    })
    await t.pending('Keep a creation draft, then find and reopen it from Drafts')
  },
}
