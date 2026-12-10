import type {Answer} from './app.contract.d.ts'
import {createImportSessions, type ImportSource} from './src/read/import-session'
import type {ImportPort} from './src/read/import-plan'

// Synthetic picker and writer: no network, filesystem or signing grants.
export const grants = ""

const target = {server: 'https://example.invalid', account: 'fixture', path: ['writing'], signer: 'fixture'}
const source: ImportSource = {
  source: 'wxr', sourceName: 'fixture.xml', skipped: 0,
  wordpress: {site: 'Example journal', counts: {posts: 2, pages: 1, authors: 1}},
  candidates: ['first', 'second', 'third'].map((title) => ({title, path: [title], blocks: []})),
}
const writes: string[] = []
let failOnce = true
const port: ImportPort = {
  authorize: async () => true,
  inspect: async (_, segments) => writes.includes(segments.join('/')) ? {kind: 'document', version: 'fixture-v1'} : {kind: 'free'},
  publish: async (_, entry) => {
    if (entry.expectedVersion !== null) throw new Error('Fixture accepts creates only')
    const path = entry.destination.join('/')
    if (entry.title === 'second' && failOnce) {
      failOnce = false
      throw new Error('Fixture write failed')
    }
    writes.push(path)
    return {address: `hm://fixture/${path}`}
  },
}
const sessions = createImportSessions(port)
export const answer: Answer = async (_, [command]) => {
  const job = sessions.open(target)!
  if (command === 'prepare') await job.prepare(async () => source)
  if (command === 'confirm') await job.confirm()
  if (command === 'retry') await job.retryRemaining()
  if (command === 'dismiss') job.dismiss()
  return {...job.sheet(), writes: writes.join(',') || 'none'}
}
