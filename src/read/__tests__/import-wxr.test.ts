import {expect, test} from 'bun:test'
import {importWxr, MAX_WXR_IMPORT_BYTES} from '../import-wxr'

const exportXml = (
  items = '',
) => `<rss xmlns:w="http://wordpress.org/export/1.2/" xmlns:c="http://purl.org/rss/1.0/modules/content/"><channel>
  <title>Field notes</title><link>https://notes.example</link><w:wxr_version>1.2</w:wxr_version>
  <w:author><w:author_login>editor</w:author_login></w:author>${items}</channel></rss>`
const item = (
  type: string,
  status = 'publish',
  password = '',
) => `<item><title>Article</title><w:post_type>${type}</w:post_type><w:status>${status}</w:status>
  <w:post_password>${password}</w:post_password><link>https://notes.example/archive/entry/</link><c:encoded><![CDATA[<h1>Intro</h1><p><a href="details">Details</a></p>]]></c:encoded></item>`

test('inventories posts/pages/authors but converts only public entries, without identity material', () => {
  const doc = importWxr(
    exportXml(
      item('post') + item('page') + item('attachment') + item('post', 'draft') + item('page', 'publish', 'protected'),
    ),
  )
  expect(doc.site).toBe('Field notes')
  expect(doc.counts).toEqual({posts: 2, pages: 2, authors: 1})
  expect(doc.documents.map((d) => [d.type, d.path])).toEqual([
    ['post', ['archive', 'entry']],
    ['page', ['archive', 'entry-2']],
  ])
  expect(doc.documents[0].title).toBe('Article')
  const [heading] = doc.documents[0].blocks
  expect(heading.block.text).toBe('Intro')
  expect(heading.children![0].block.annotations![0].link).toBe('https://notes.example/archive/entry/details')
  expect(Object.keys(doc.documents[0]).sort()).toEqual(['blocks', 'path', 'title', 'type', 'warnings'])
})

test('requires a well-formed WordPress export without a DTD', () => {
  expect(importWxr(exportXml()).documents).toEqual([])
  for (const s of ['<rss><channel/></rss>', exportXml().slice(0, -4), '<!DOCTYPE rss>' + exportXml()])
    expect(() => importWxr(s)).toThrow()
  expect(() => importWxr('x'.repeat(MAX_WXR_IMPORT_BYTES + 1))).toThrow('4 MiB')
})
