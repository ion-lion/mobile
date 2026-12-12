import {safeAgentSecretTarget} from './envelope'

export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024
export const MAX_MESSAGE_ATTACHMENTS = 16
// Bound synchronous CBOR and signing work even if the server offers larger chunks.
const CLIENT_CHUNK_BYTES = 256 * 1024
const idPattern = /^[a-f0-9]{64}$/

export type AttachmentInfo = {id: string; name: string; size: number; mimeType?: string}
type Reply = Record<string, unknown>
type Request = (action: Reply) => Promise<Reply>

export function attachmentInfo(value: unknown): AttachmentInfo | undefined {
  if (!value || typeof value !== 'object') return
  const {id, name, size, mimeType} = value as Reply
  if (typeof id !== 'string' || !idPattern.test(id) || typeof name !== 'string' || !name.trim()) return
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_ATTACHMENT_BYTES) return
  return {id, name, size, ...(typeof mimeType === 'string' && mimeType ? {mimeType} : {})}
}

export function messageAttachmentParts(ids: string[]) {
  const unique = [...new Set(ids)]
  if (unique.length > MAX_MESSAGE_ATTACHMENTS) throw new Error('Attach up to 16 files per message.')
  if (unique.some((id) => typeof id !== 'string' || !idPattern.test(id))) throw new Error('An attachment is not ready.')
  return unique.map((id) => ({type: 'attachment' as const, id}))
}

function requirePrivateTransport(base: string) {
  if (!safeAgentSecretTarget(base)) throw new Error('Use an HTTPS agent server to send or open attachments.')
}

export async function uploadSessionAttachment(options: {
  base: string
  sessionId: string
  file: Omit<AttachmentInfo, 'id'>
  request: Request
  readChunk: (offset: number, length: number) => Promise<Uint8Array>
  signal?: AbortSignal
}): Promise<AttachmentInfo> {
  const {base, sessionId, file, request, readChunk, signal} = options
  requirePrivateTransport(base)
  if (!sessionId || !file.name.trim() || !Number.isSafeInteger(file.size) || file.size < 1) {
    throw new Error('Choose a nonempty file.')
  }
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('Choose a file no larger than 100 MiB.')
  signal?.throwIfAborted()
  const begin = await request({
    _: 'BeginFileUpload',
    target: {kind: 'session-attachment', sessionId, name: file.name, ...(file.mimeType ? {mimeType: file.mimeType} : {})},
    size: file.size,
  })
  const {uploadId, maxChunkBytes} = begin
  if (begin._ !== 'BeginFileUploadResponse' || typeof uploadId !== 'string' || !uploadId) {
    throw new Error('The agent server could not start the upload.')
  }
  try {
    if (typeof maxChunkBytes !== 'number' || !Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 1) {
      throw new Error('The agent server returned an invalid upload limit.')
    }
    for (let offset = 0; offset < file.size; ) {
      signal?.throwIfAborted()
      const length = Math.min(CLIENT_CHUNK_BYTES, maxChunkBytes, file.size - offset)
      const content = await readChunk(offset, length)
      signal?.throwIfAborted()
      if (content.byteLength !== length) throw new Error('The file changed while uploading.')
      const appended = await request({_: 'AppendFileUploadChunk', uploadId, offset, content})
      offset += length
      if (appended._ !== 'AppendFileUploadChunkResponse' || appended.received !== offset) {
        throw new Error('The agent server did not confirm the uploaded bytes.')
      }
    }
    signal?.throwIfAborted()
    const committed = await request({_: 'CommitFileUpload', uploadId})
    const info = attachmentInfo(committed.attachment)
    if (committed._ !== 'CommitFileUploadResponse' || !info || info.size !== file.size) {
      throw new Error('The agent server did not confirm the attachment.')
    }
    signal?.throwIfAborted()
    return info
  } catch (error) {
    // Best effort: the server also expires unfinished chunk uploads.
    try { await request({_: 'AbortFileUpload', uploadId}) } catch {}
    throw error
  }
}

export async function readSessionAttachment(base: string, sessionId: string, id: string, request: Request) {
  requirePrivateTransport(base)
  if (!sessionId || !idPattern.test(id)) throw new Error('This file is no longer available.')
  const reply = await request({_: 'ReadSessionAttachment', sessionId, attachmentId: id})
  const info = attachmentInfo(reply.attachment)
  if (reply._ !== 'ReadSessionAttachmentResponse' || info?.id !== id ||
      !(reply.data instanceof Uint8Array) || reply.data.length !== info.size) {
    throw new Error('The agent server returned an invalid attachment.')
  }
  return {info, data: reply.data}
}
