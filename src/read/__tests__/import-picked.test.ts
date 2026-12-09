import {expect, test} from 'bun:test'
import {preparePickedImport} from '../import-picked'

const root = 'doc:/7/Notes'
function fixture(entries: Record<string, string | string[] | Uint8Array>) {
  const reads: string[] = []
  const encode = (value: string | Uint8Array) => typeof value === 'string' ? new TextEncoder().encode(value) : value
  const fs = {
    async stat(path: string) {
      const value = entries[path]
      if (value === undefined) throw new Error('Unknown handle')
      return {isFile: !Array.isArray(value), isDirectory: Array.isArray(value), size: Array.isArray(value) ? 0 : encode(value).byteLength}
    },
    async readdir(path: string) { return entries[path] as string[] },
    async readFile(path: string) { reads.push(path); return Uint8Array.from(encode(entries[path] as string | Uint8Array)).buffer },
  }
  return {fs, reads}
}

test('prepares mixed documents in stable order without reading unrelated files', async () => {
  const {fs, reads} = fixture({
    [root]: ['Über.md', '..', 'sub', 'photo.jpg'],
    [`${root}/sub`]: ['intro.tex'],
    [`${root}/sub/intro.tex`]: '\\section{First section}\nSome text.',
    [`${root}/photo.jpg`]: 'not read',
    [`${root}/Über.md`]: '# A heading\n\nSome text.',
  })
  const result = await preparePickedImport(fs, 'folder', root)
  expect(result.candidates.map((entry) => entry.path)).toEqual([['intro'], ['uber']])
  expect(result.skipped).toBe(2)
  expect(reads).toEqual([`${root}/sub/intro.tex`, `${root}/Über.md`])
})

test('rejects an empty folder and invalid handles before reading file contents', async () => {
  const {fs, reads} = fixture({[root]: []})
  await expect(preparePickedImport(fs, 'folder', root)).rejects.toThrow('No documents found inside the selected directory.')
  await expect(preparePickedImport(fs, 'file', 'app:/private.md')).rejects.toThrow('Files first')
  await expect(preparePickedImport(fs, 'file', `${root}/file.md`)).rejects.toThrow('Files first')
  expect(reads).toEqual([])
})

test('rejects an oversized selection before a read and rejects invalid UTF-8', async () => {
  const path = 'doc:/9/notes.md'
  const {fs, reads} = fixture({[path]: new Uint8Array(256 * 1024 + 1)})
  await expect(preparePickedImport(fs, 'file', path)).rejects.toThrow('256 KiB')
  expect(reads).toEqual([])
  const invalid = fixture({[path]: new Uint8Array([0xff])})
  await expect(preparePickedImport(invalid.fs, 'file', path)).rejects.toThrow()
})

test('maps a WXR selection to preview metadata and an import address', async () => {
  const path = 'doc:/3/site.xml'
  const {fs} = fixture({[path]: `<rss xmlns:w="http://wordpress.org/export/1.2/" xmlns:c="http://purl.org/rss/1.0/modules/content/"><channel>
    <title>Site</title><w:wxr_version>1.2</w:wxr_version><w:author><w:author_login>writer</w:author_login></w:author>
    <item><title>Article</title><w:post_type>post</w:post_type><w:status>publish</w:status><c:encoded><![CDATA[<p>Post body.</p>]]></c:encoded></item>
    </channel></rss>`})
  const result = await preparePickedImport(fs, 'wxr', path)
  expect(result.wordpress).toEqual({site: 'Site', counts: {posts: 1, pages: 0, authors: 1}})
  expect(result.candidates.map(({title, path}) => ({title, path}))).toEqual([{title: 'Article', path: ['article']}])
})
