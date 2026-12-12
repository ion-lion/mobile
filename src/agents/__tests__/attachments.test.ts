import {expect, test} from 'bun:test'
import {MAX_ATTACHMENT_BYTES, messageAttachmentParts, readSessionAttachment, uploadSessionAttachment} from '../attachments'

const id = 'a'.repeat(64)
const base = 'https://agents.example'
const sessionId = 'session-1'
const file = {name: 'notes.txt', mimeType: 'text/plain', size: 5}
const info = {...file, id}
const bytes = new Uint8Array([4, 8, 15, 16, 23])

test('uploads bounded byte slices into the session attachment target', async () => {
  const calls: Record<string, unknown>[] = []
  const result = await uploadSessionAttachment({base, sessionId, file,
    readChunk: async (offset, length) => bytes.slice(offset, offset + length),
    request: async (action) => {
      calls.push(action)
      switch (action._) {
        case 'BeginFileUpload': return {_: 'BeginFileUploadResponse', uploadId: 'upload', maxChunkBytes: 2}
        case 'AppendFileUploadChunk': return {_: 'AppendFileUploadChunkResponse', received: Number(action.offset) + (action.content as Uint8Array).length}
        default: return {_: 'CommitFileUploadResponse', attachment: info}
      }
    },
  })
  expect(calls).toEqual([
    {_: 'BeginFileUpload', target: {kind: 'session-attachment', sessionId, name: file.name, mimeType: file.mimeType}, size: 5},
    {_: 'AppendFileUploadChunk', uploadId: 'upload', offset: 0, content: bytes.slice(0, 2)},
    {_: 'AppendFileUploadChunk', uploadId: 'upload', offset: 2, content: bytes.slice(2, 4)},
    {_: 'AppendFileUploadChunk', uploadId: 'upload', offset: 4, content: bytes.slice(4)},
    {_: 'CommitFileUpload', uploadId: 'upload'},
  ])
  expect(result).toEqual(info)
})

test('abort stops before pushing bytes and discards an unfinished upload', async () => {
  const controller = new AbortController()
  const calls: unknown[] = []
  await expect(uploadSessionAttachment({base, sessionId, file, signal: controller.signal,
    readChunk: async () => { controller.abort(); return bytes },
    request: async (action) => {
      calls.push(action._)
      return {_: 'BeginFileUploadResponse', uploadId: 'upload', maxChunkBytes: 8}
    },
  })).rejects.toThrow()
  expect(calls).toEqual(['BeginFileUpload', 'AbortFileUpload'])
})

test('rejects remote HTTP and oversize files without reading bytes or sending an action', async () => {
  const unexpected = async (): Promise<never> => { throw new Error('unexpected I/O') }
  const options = {base, sessionId, file, readChunk: unexpected, request: unexpected}
  await expect(uploadSessionAttachment({...options, base: 'http://agents.example'})).rejects.toThrow('HTTPS')
  await expect(uploadSessionAttachment({...options, file: {...file, size: MAX_ATTACHMENT_BYTES + 1}})).rejects.toThrow('100 MiB')
})

test('a message sends only confirmed distinct attachment ids in draft order', () => {
  const other = 'b'.repeat(64)
  expect(messageAttachmentParts([other, id, other])).toEqual([{type: 'attachment', id: other}, {type: 'attachment', id}])
  expect(() => messageAttachmentParts(['not-ready'])).toThrow('not ready')
  expect(() => messageAttachmentParts([{toString: () => id} as unknown as string])).toThrow('not ready')
  expect(() => messageAttachmentParts(Array.from({length: 17}, (_, i) => i.toString(16).padStart(64, '0')))).toThrow('16 files')
})

test('reads in the current session and rejects mismatched server replies', async () => {
  const reply = {_: 'ReadSessionAttachmentResponse', attachment: info, data: bytes}
  expect(await readSessionAttachment(base, sessionId, id, async (action) => {
    expect(action).toEqual({_: 'ReadSessionAttachment', sessionId, attachmentId: id})
    return reply
  })).toEqual({info, data: bytes})
  await expect(readSessionAttachment(base, sessionId, id, async () => ({...reply, data: bytes.slice(0, 1)}))).rejects.toThrow('invalid attachment')
})
