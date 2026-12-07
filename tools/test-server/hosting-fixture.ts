import {keyPairFromMnemonic, principalToString, signerFromKeyPair, verifyBlob} from '../../src/crypto/index'
import {decode, strictEncode} from '../../src/crypto/vendor/codecs.js'
import {
  fixtureSchema, makeDoc, readFixtureDocs, settingsMnemonic, settingsOrigin, settingsOwner,
} from './settings-fixture'

const path = '/hosting-fixture'
const site = settingsOrigin + path
const destinations = [site + '/hm/api/apps', site + '/alternate/hm/api/apps'] as const
const root = `hm://${settingsOwner}`
const appId = root + path
const HM = 'hm://hyper.media/'
const privateFields = ['apiKey', 'token']
const schema = (names: string[]) => fixtureSchema({type: HM + 'struct', properties: Object.fromEntries(
  names.map(name => [name, {required: true, value: {type: HM + 'string'}}]),
)})
const pair = keyPairFromMnemonic(settingsMnemonic)
const signer = signerFromKeyPair(pair)
const home = await makeDoc('', {name: 'Hosting fixture owner', siteUrl: site}, [], signer)
const doc = await makeDoc(path, {
  name: 'Hosting fixture app', type: HM + 'app', appEnvironmentUrl: destinations[0],
  publicConfigSchema: schema(['region']), privateConfigSchema: schema(privateFields),
}, [], signer)
pair.privateKey.fill(0)
export const hostingPublishTarget = {doc, destinations}
const docs = [home, doc]

// Independent servers. Retain key presence only, never a request, value, or digest.
type Run = {keys: Set<string>; createdAt: number; updatedAt: number}
const records = new Map<string, Run>()
const audit = () => ({checks: 0, runs: 0, updates: 0, stops: 0})
let counts = audit()
const empty = (status: number) => new Response(null, {status})
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
const keys = (v: unknown, names: string[]) => isMap(v) && Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k))
const owner = (v: unknown) => v instanceof Uint8Array && principalToString(v) === settingsOwner
const cbor = (value: unknown) => new Response(strictEncode(value), {headers: {'Content-Type': 'application/cbor'}})

async function runtime(req: Request, base: string) {
  if (req.method !== 'POST') return empty(405)
  if (req.headers.get('content-type') !== 'application/cbor') return empty(415)
  const bytes = new Uint8Array(await req.arrayBuffer())
  try {
    if (bytes.length > 64 * 1024) return empty(413)
    const envelope = decode(bytes) as any
    if (!keys(envelope, ['type', 'protocol', 'action', 'signer', 'account', 'sig']) ||
      envelope.type !== 'AgentsAction' || envelope.protocol !== 4 || !owner(envelope.signer) ||
      !owner(envelope.account) || !verifyBlob(bytes)) return empty(422)
    const {action} = envelope
    const fields = ['_', 'appId', 'ts']
    if (action?._ === 'RunApp' && Object.hasOwn(action, 'privateConfig')) fields.push('privateConfig')
    if (!keys(action, fields) || action.appId !== appId || !Number.isSafeInteger(action.ts) || action.ts < 0) return empty(422)
    let run = records.get(base)
    switch (action._) {
      case 'GetAppRun': break
      // Seed allows an owner to check a candidate *before* publishing its URL.
      case 'CheckAppRun': counts.checks++; break
      case 'RunApp': {
        if (base !== doc.metadata.appEnvironmentUrl || doc.region !== 'north') return empty(409)
        const patch = action.privateConfig === undefined ? {} : action.privateConfig
        if (!isMap(patch) || Object.entries(patch).some(([k, v]) =>
          !privateFields.includes(k) || typeof v !== 'string' || !v.length)) return empty(422)
        const merged = new Set([...(run?.keys ?? []), ...Object.keys(patch)])
        if (privateFields.some(k => !merged.has(k))) return empty(422)
        const now = Math.max(Date.now(), run?.updatedAt ?? 0)
        if (run) counts.updates++
        else counts.runs++
        run = {keys: merged, createdAt: run?.createdAt ?? now, updatedAt: now}
        records.set(base, run)
        break
      }
      case 'StopApp':
        records.delete(base)
        counts.stops++
        run = undefined
        break
      default: return empty(422)
    }
    const info = run ? {appId, spaceUid: settingsOwner, startedBy: settingsOwner, createdAt: run.createdAt,
      updatedAt: run.updatedAt, privateConfigKeys: [...run.keys].sort()} : null
    return cbor(action._ === 'CheckAppRun' ? {_: 'AppRunCheckResponse', allowed: true, run: info} : {_: 'AppRunResponse', run: info})
  } catch {
    return empty(400)
  } finally {
    bytes.fill(0)
  }
}

async function control(req: Request) {
  if (req.method !== 'POST') return empty(405)
  const body = await req.json().catch(() => null)
  if (keys(body, ['reset']) && body.reset === true) {
    records.clear()
    counts = audit()
    doc.counts.publishes = 0
    doc.version = doc.genesis
    doc.blobs = new Map(doc.initialBlobs)
    doc.changes.splice(1)
    doc.region = undefined
    doc.metadata.appEnvironmentUrl = destinations[0]
  } else if (!keys(body, ['expect']) || !isMap(body.expect)) return empty(400)
  const run = records.get(String(doc.metadata.appEnvironmentUrl))
  const snapshot = {...counts, publishes: doc.counts.publishes, running: !!run, privateConfigKeys: [...(run?.keys ?? [])].sort()}
  const matches = Object.entries(body.expect ?? {}).every(([k, v]) => Object.hasOwn(snapshot, k) &&
    JSON.stringify(snapshot[k as keyof typeof snapshot]) === JSON.stringify(v))
  return Response.json(snapshot, {status: matches ? 200 : 409})
}

export async function hostingFixture(req: Request, url: URL): Promise<Response | null> {
  if (url.pathname === path + '/control') return control(req)
  if (url.pathname === path + '/hm/api/config') return req.method === 'GET'
    ? Response.json({appEnvironmentUrl: destinations[0]}) : empty(405)
  const base = destinations.find(base => new URL(base).pathname + '/message' === url.pathname)
  if (base) return runtime(req, base)
  if (url.pathname === path || url.pathname.startsWith(path + '/')) return empty(404)
  if ((url.pathname === '/api/Resource' && url.searchParams.get('id') === root) ||
    [...url.searchParams.values()].includes(appId) ||
    (url.pathname.startsWith('/ipfs/') && docs.some(d => d.blobs.has(url.pathname.slice(6)))))
    return readFixtureDocs(req, url, docs)
  return null
}
