import {base58btc} from 'multiformats/bases/base58'
import {CID} from 'multiformats/cid'
import {cidFromBytes, verifyBlob} from '../../src/crypto/blob'
import {decode, encode} from '../../src/crypto/cbor'
import {profileAccount} from './profile-fixture'

const home = `hm://${profileAccount}`
const notes = `${home}/notes`
const source = `${notes}/source`
const mirror = `${home}/field-mirror`
const archivedVersion = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const fixtureCid = (label: string) => cidFromBytes(encode({fixture: 'doc04', label})).toString()
const idOf = (address: string) => ({id: address, uid: profileAccount, path: address.slice(home.length).split('/').slice(1)})
const api = (json: unknown) => Response.json({json}, {headers: {'Cache-Control': 'no-store'}})
const error = (message: string, status: number) => Response.json({error: message}, {status})

function makeDocument(address: string, name: string, text: string, version = fixtureCid(name), updateTime = '2025-02-01T00:00:00Z') {
  const genesis = fixtureCid(address)
  return {
    account: profileAccount, path: address.slice(home.length), metadata: {name}, version, updateTime,
    genesis, generationInfo: {generation: '1', genesis}, visibility: 'PUBLIC', authors: [profileAccount],
    content: [{block: {id: 'notes001', type: 'Paragraph', text}}],
  }
}
const homeDocument = makeDocument(home, 'Fixture home', 'Home of the field notes fixture.')
const notesDocument = makeDocument(notes, 'Notes', 'Field notes live here.')
const latestDocument = makeDocument(source, 'Latest field notes', 'Latest field notes body.')
const archivedDocument = makeDocument(source, 'Archived field notes', 'Archived field notes body.', archivedVersion, '2025-01-01T00:00:00Z')
const documents = new Map([[home, homeDocument], [notes, notesDocument], [source, latestDocument]])

function readDocument(address: string, version: string | null) {
  if (address === source && version === archivedVersion) return archivedDocument
  const doc = documents.get(address)
  return !version || version === doc?.version ? doc : undefined
}

type Run = {
  posts: number
  validRefs: number
  hiddenDestinationReads: number
  confirmedDestinationReads: number
  confirmedTargetReads: number
  revealed: boolean
}
let active: Run | undefined

const owner = (principal: unknown) => principal instanceof Uint8Array && base58btc.encode(principal) === profileAccount
const positiveInteger = (value: unknown) => (typeof value === 'number' || typeof value === 'bigint') &&
  Number.isSafeInteger(Number(value)) && Number(value) > 0

async function validMirrorRef(req: Request): Promise<boolean> {
  try {
    const {blobs} = decode<{blobs: {cid?: string; data: Uint8Array}[]}>(new Uint8Array(await req.arrayBuffer()))
    if (!Array.isArray(blobs) || blobs.length !== 1) return false
    const {data, cid} = blobs[0]!
    if (!(data instanceof Uint8Array) || (cid !== undefined && cid !== cidFromBytes(data).toString())) return false
    const ref = decode<Record<string, any>>(data)
    const redirect = ref.redirect
    return ref.type === 'Ref' && owner(ref.signer) && (ref.space === undefined || owner(ref.space)) &&
      ref.path === '/field-mirror' && CID.asCID(ref.genesisBlob)?.toString() === latestDocument.genesis &&
      positiveInteger(ref.ts) && positiveInteger(ref.generation) &&
      ref.capability === undefined && ref.visibility === undefined &&
      Array.isArray(ref.heads) && ref.heads.length === 0 &&
      redirect?.republish === true && redirect.path === '/notes/source' &&
      (redirect.space === undefined || owner(redirect.space)) &&
      Object.keys(redirect).every(key => ['path', 'space', 'republish'].includes(key)) && verifyBlob(data)
  } catch {
    return false
  }
}

function readApi(run: Run, url: URL): Response {
  const requested = url.searchParams.get('id') ?? ''
  const [address = '', query] = requested.split('?', 2)
  const version = new URLSearchParams(query).get('v')
  const document = readDocument(address, version)
  switch (url.pathname) {
    case '/hm/api/config': return Response.json({registeredAccountUid: profileAccount})
    case '/api/Resource':
    case '/api/DocumentInfo':
    case '/api/ResourceMetadata': {
      const resource = url.pathname === '/api/Resource'
      if (address === mirror) {
        if (resource && requested === mirror) {
          // The vacant-address preflight and any GET while the body is being verified do not count.
          if (run.revealed) run.confirmedDestinationReads++
          else if (run.validRefs) run.hiddenDestinationReads++
        }
        if (run.revealed) return api({type: 'redirect', id: idOf(mirror), republish: true, redirectTarget: source})
      }
      if (resource && requested === source && run.confirmedDestinationReads) run.confirmedTargetReads++
      const id = documents.has(address) || address === mirror ? idOf(address) : undefined
      if (!document) return api({type: 'not-found', id})
      if (resource) return api({type: 'document', id, document})
      const {content, ...info} = document
      return api({type: 'document', ...info, id})
    }
    case '/api/Account':
      return api(requested === profileAccount
        ? {type: 'account', id: idOf(home), metadata: homeDocument.metadata}
        : {type: 'account-not-found'})
    case '/api/ListAccounts': return api({accounts: [{id: idOf(home), metadata: homeDocument.metadata}]})
    case '/api/ListCapabilities': return api({capabilities: []})
    case '/api/InteractionSummary': return api({comments: 0, citations: 0, blocks: []})
    case '/api/Query': return api({results: []})
    case '/api/ListChanges': {
      const target = url.searchParams.get('targetId')
      const revisions = target === source || (target === mirror && run.revealed) ? [archivedDocument, latestDocument]
        : target === home ? [homeDocument] : target === notes ? [notesDocument] : []
      const changes = revisions.map(({version, updateTime}, i) => ({
        id: version, author: profileAccount, createTime: updateTime, deps: i ? [revisions[i - 1]!.version] : [],
      }))
      return api({latestVersion: revisions.at(-1)?.version, changes})
    }
    default: return error('No local DOC04 fixture for this endpoint.', 404)
  }
}

/** Use the combined server's existing listener. Never delegate a DOC04 control request or active Seed API request. */
export async function handleDocActionsFixture(req: Request, url: URL): Promise<Response | null> {
  if (url.pathname === '/doc04' || url.pathname.startsWith('/doc04/')) {
    if (req.method !== 'POST') return error('DOC04 controls require POST.', 405)
    if (url.pathname === '/doc04/start') {
      active = {posts: 0, validRefs: 0, hiddenDestinationReads: 0, confirmedDestinationReads: 0, confirmedTargetReads: 0, revealed: false}
      return Response.json({ok: true})
    }
    if (url.pathname === '/doc04/reset') {
      active = undefined
      return Response.json({ok: true})
    }
    const run = active
    if (!run) return error('Start the DOC04 fixture first.', 409)
    let ok: boolean
    switch (url.pathname) {
      case '/doc04/assert-draft':
        ok = run.posts === 0
        break
      case '/doc04/reveal':
        ok = !run.revealed && run.posts === 1 && run.validRefs === 1 && run.hiddenDestinationReads >= 2
        if (ok) run.revealed = true
        break
      case '/doc04/assert-mirror':
        ok = run.revealed && run.posts === 1 && run.validRefs === 1 &&
          run.confirmedDestinationReads > 0 && run.confirmedTargetReads > 0
        // A failed final assertion should not leave this fixture installed for another suite either.
        active = undefined
        break
      default: return error('Unknown DOC04 control.', 404)
    }
    return Response.json({ok, ...run}, {status: ok ? 200 : 409})
  }

  const run = active
  if (!run || (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/hm/'))) return null
  if (req.method === 'GET') return readApi(run, url)
  if (req.method === 'POST' && url.pathname === '/api/PublishBlobs') {
    run.posts++
    if (!(await validMirrorRef(req))) return error('Expected one signed DOC04 mirror Ref.', 409)
    run.validRefs++
    // Record that the write arrived; simulate an uncertain response without exposing the mirror yet.
    return error('DOC04 received the mirror but its response is unavailable.', 503)
  }
  return error('Unsupported DOC04 Seed API request.', 405)
}
