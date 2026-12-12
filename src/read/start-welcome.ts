const path = 'app:/data/start-welcome'
const marker = 'done\n'

type Files = {
  readFile(path: string): Promise<ArrayBuffer | Uint8Array>
  atomicWriteFile(path: string, bytes: Uint8Array): Promise<unknown>
}

// Install-local, shared by all browser tabs, and deliberately independent of the active signer.
export async function loadStartWelcome(fs: Pick<Files, 'readFile'>) {
  try {
    const bytes = await fs.readFile(path)
    if (new TextDecoder().decode(bytes) !== marker) throw new Error('Invalid Start welcome preference')
    return {ready: true, done: true}
  } catch (error) {
    if ((error as {code?: string}).code === 'ENOENT') return {ready: true, done: false}
    throw error
  }
}

export async function saveStartWelcome(fs: Pick<Files, 'atomicWriteFile'>) {
  await fs.atomicWriteFile(path, new TextEncoder().encode(marker))
  return {ready: true, done: true}
}
