// Exact's storage bridge has no ranged reads. Bound the single native read before signing.
export const PICKED_FILE_LIMIT = 16 * 1024 * 1024
const pickedRoot = /^app:\/tmp\/(?:picked|camera)\/(?!\.{1,2}$)[\w.-]+$/
const previewRoot = /^app:\/tmp\/agent-attachments\/(?!\.{1,2}$)[\w.-]+$/

export function isAttachmentTemp(path: string) {
  return pickedRoot.test(path) || previewRoot.test(path)
}

type PickedFileStorage = {
  stat(path: string): Promise<{isFile: boolean; size: number}>
  readFile(path: string): Promise<ArrayBuffer>
}

export async function readPickedAttachment(fs: PickedFileStorage, path: string, size: number) {
  if (!pickedRoot.test(path)) throw new Error('Choose a file using the picker.')
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('Choose a nonempty file.')
  if (size > PICKED_FILE_LIMIT) throw new Error('Choose a file no larger than 16 MiB on this device.')
  const stat = await fs.stat(path)
  if (!stat.isFile || stat.size !== size) throw new Error('The file changed. Choose it again.')
  const bytes = new Uint8Array(await fs.readFile(path))
  if (bytes.length !== size) throw new Error('The file changed. Choose it again.')
  return bytes
}

export function formatAttachmentSize(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`
  return `${(size / (1024 * 1024)).toFixed(1)} MiB`
}

export function attachmentPreviewKind(type: string) {
  if (['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(type)) return 'image'
  if (type === 'application/pdf') return 'pdf'
  if (['text/plain', 'text/csv', 'text/markdown', 'application/json'].includes(type)) return 'text'
  return 'file'
}

export function attachmentPreviewName(name: string, type: string) {
  // Don't use server-controlled path components, or route active document types to an iframe.
  const ext = ({'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf'} as Record<string, string>)[type]
  return ext ? `preview.${ext}` : name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-88) || 'attachment'
}
