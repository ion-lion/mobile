// Run against the disposable creation fixture with its public test-vector identity selected.
export default {
  id: 'US-DOC-09',
  title: 'Import a document from a file or a website',
  story: 'mobile/user-workflows/documents/import-a-document',
  async run(t) {
    await t.step('Open Import from Page details on a writable page', async () => {
      await t.tap('open-site')
      await t.type('site-url', 'hm://z6MkhMSRCyK9KkAzTmzTKSfuNMaEuYZUJacWmbqiHYkCQgSW/create-document-fixture')
      await t.tap('site-url-open')
      await t.expectText('doc-title', 'Creation fixture')
      await t.tap('page-details')
      await t.tap('page-details-new')
      await t.tap('new-child-import')
      await t.see('read-import-file')
      await t.see('read-import-folder')
      await t.see('read-import-wxr')
    })
    await t.pending('Select a fixture from native Files and inspect its destination and signer')
    await t.pending('Confirm the import, read the signed body and recover from a mid-batch failure')
    await t.pending('Preview a web URL and separately confirm WordPress overwrites when both safeguards are available')
  },
}
