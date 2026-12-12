import {api} from './client'

type Space = {uid: string; title: string}
type Probe = {space?: Space; error?: string}

// GET ListAccounts returns the server's known accounts without pagination. Bound the
// follow-up work, not the size of that response or of a ListCapabilities response.
const ACCOUNT_LIMIT = 32
const CONCURRENCY = 4
const isUid = (uid: unknown): uid is string => typeof uid === 'string' && /^z[1-9A-HJ-NP-Za-km-z]+$/.test(uid)
const name = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const root = (uid: string) => `hm://${uid}`
const isRootPath = (path: unknown) => path == null || (Array.isArray(path) && path.length === 0)
const reason = (e: unknown) => e instanceof Error ? e.message : 'The request failed.'

/**
 * Discover suggestions on this server, not authorization. The web ListCapabilities
 * route takes a packed targetId and returns grants at that path and its ancestors.
 * The daemon's delegate lookup and site-wide wildcard are not exposed by that route,
 * so root probes cannot enumerate path-only grants. Keep manual destinations possible;
 * the final write must check the actual parent and the resulting address.
 */
export async function docDestinations(server: string, account: string, visit: string, request = api):
    Promise<{visit: string; spaces: Space[]; error: string}> {
  if (!isUid(account)) return {visit, spaces: [], error: 'The selected account is invalid.'}

  async function readHome(uid: string, fallback = ''): Promise<Space | undefined> {
    const resource = await request(server, 'Resource', {id: root(uid)})
    if (resource?.id?.uid !== uid || !isRootPath(resource.id.path)) {
      throw new Error('The server did not confirm the home address.')
    }
    if (['not-found', 'tombstone', 'redirect'].includes(resource.type)) return undefined
    if (resource.type === 'error') throw new Error(name(resource.message) || 'The home could not be read.')
    const doc = resource.document
    if (resource.type !== 'document' || doc?.account !== uid || doc.path !== '') {
      throw new Error('The server did not return a home document.')
    }
    return {uid, title: name(doc.metadata?.name) || fallback || uid}
  }

  // Home discovery is independent of the account listing and always comes first if found.
  const ownHome = readHome(account).then(
    space => ({space}),
    (e): Probe => ({error: `Could not read your home: ${reason(e)}`}),
  )
  const candidates: Space[] = []
  const errors: string[] = []
  try {
    const result = await request(server, 'ListAccounts', {})
    if (!Array.isArray(result?.accounts)) throw new Error('The server did not return an account list.')
    const seen = new Set([account])
    for (const row of result.accounts) {
      const uid = row?.id?.uid
      if (!isUid(uid) || !isRootPath(row.id.path) || seen.has(uid)) continue
      if (candidates.length === ACCOUNT_LIMIT) {
        errors.push(`Only the first ${ACCOUNT_LIMIT} other known accounts were checked.`)
        break
      }
      seen.add(uid)
      candidates.push({uid, title: name(row.metadata?.name)})
    }
  } catch (e) {
    errors.push(`Could not list other spaces: ${reason(e)}`)
  }

  const probes: Probe[] = []
  let next = 0
  async function checkCandidates() {
    while (next < candidates.length) {
      const i = next++
      const {uid, title} = candidates[i]!
      try {
        const result = await request(server, 'ListCapabilities', {targetId: root(uid)})
        if (!Array.isArray(result?.capabilities)) throw new Error('The server did not return capabilities.')
        const writable = result.capabilities.some((cap: any) =>
          typeof cap?.id === 'string' && cap.id !== '' && cap.account === uid && cap.delegate === account &&
          (cap.role === 'WRITER' || cap.role === 'AGENT') && cap.path === '' && !cap.isExact && !cap.noRecursive,
        )
        probes[i] = {space: writable ? await readHome(uid, title) : undefined}
      } catch (e) {
        probes[i] = {error: reason(e)}
      }
    }
  }
  const [own] = await Promise.all([ownHome, ...Array.from({length: Math.min(CONCURRENCY, candidates.length)}, checkCandidates)])
  if ('error' in own && own.error) errors.unshift(own.error)
  const failures = probes.flatMap(probe => probe.error ? [probe.error] : [])
  if (failures.length) errors.push(`Could not check ${failures.length} delegated space(s): ${failures[0]}`)
  return {visit, spaces: [own, ...probes].flatMap(probe => probe.space ? [probe.space] : []), error: errors.join(' ')}
}
