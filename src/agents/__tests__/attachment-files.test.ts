import {expect, test} from 'bun:test'
import {attachmentPreviewKind, attachmentPreviewName, isAttachmentTemp, PICKED_FILE_LIMIT, readPickedAttachment} from '../attachment-files'

test('bridge refuses a large or out-of-scope path before reading any bytes', async () => {
  let touched = false
  const fs = {stat: async () => { touched = true; throw new Error("Unexpected stat") }, readFile: async () => new ArrayBuffer(0)}
  await expect(readPickedAttachment(fs, 'app:/tmp/picked/1.jpg', PICKED_FILE_LIMIT + 1)).rejects.toThrow('16 MiB')
  await expect(readPickedAttachment(fs, 'app:/data/seed-keys', 1)).rejects.toThrow('picker')
  await expect(readPickedAttachment(fs, 'app:/tmp/picked/..', 1)).rejects.toThrow('picker')
  expect(isAttachmentTemp('app:/tmp/agent-attachments/.')).toBe(false)
  expect(isAttachmentTemp('app:/tmp/agent-attachments/..')).toBe(false)
  expect(touched).toBe(false)
})

test('bridge reads only a regular picker copy with matching size', async () => {
  const fs = {stat: async () => ({isFile: true, size: 2}), readFile: async () => new Uint8Array([4, 7]).buffer}
  expect(await readPickedAttachment(fs, 'app:/tmp/picked/1.jpg', 2)).toEqual(new Uint8Array([4, 7]))
  await expect(readPickedAttachment(fs, 'app:/tmp/picked/1.jpg', 1)).rejects.toThrow('changed')
})

test('only render known inert formats and never use a remote path component', () => {
  expect(attachmentPreviewKind('image/svg+xml')).toBe('file')
  expect(attachmentPreviewKind('text/html')).toBe('file')
  expect(attachmentPreviewKind('text/plain')).toBe('text')
  expect(attachmentPreviewName('../../escape.html', 'application/pdf')).toBe('preview.pdf')
  expect(attachmentPreviewName('../../escape.html', 'text/html')).not.toContain('/')
})
