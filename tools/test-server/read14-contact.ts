import {CID} from 'multiformats/cid'
import {base58btc} from 'multiformats/bases/base58'
import selected from './read14-contact-fixtures.json'

// The bodies and selected CIDs are from #1610's old.pb and latest.pb. Only the
// address envelope is built from the request, as the shared gateway does.
const {account, id: record} = selected.old.contact
const path = [record.split('/')[1]!]
const iri = `hm://${record}`
const oldPin = CID.parse(selected.old.version).toString(base58btc)
const faults = ['stale', 'missing-version', 'wrong-record'] as const
type Fault = typeof faults[number]
let reads: string[] = []
let unexpected: string[] = []
let nextFaults: Fault[] = []

/** Runs inside the combined loopback fixture, before forwarding or other fixtures. */
export async function handleRead14Contact(req: Request, url: URL): Promise<Response | null> {
  if (req.method === 'POST' && url.pathname === '/read14-contact/reset') {
    const {faults: queue = []} = await req.json()
    if (!Array.isArray(queue) || !queue.every((fault) => faults.includes(fault)))
      return Response.json({error: 'Unknown contact fixture fault'}, {status: 400})
    reads = []
    unexpected = []
    nextFaults = [...queue]
    return Response.json({ok: true})
  }
  if (req.method === 'POST' && url.pathname === '/read14-contact/assert') {
    const {pins} = await req.json()
    const expected = Array.isArray(pins) ? pins.map((pin) => pin === null ? iri : `${iri}?v=${pin}`) : null
    const ok = JSON.stringify(reads) === JSON.stringify(expected) && !unexpected.length && !nextFaults.length
    if (!ok) console.error('READ14 contact fixture:', {expected, reads, unexpected, nextFaults})
    return Response.json({ok, expected, reads, unexpected, nextFaults}, {status: ok ? 200 : 409})
  }
  const address = url.searchParams.get('id')
  if (req.method === 'GET' && url.pathname === '/api/Resource' &&
      (address === iri || address?.startsWith(`${iri}?`) || address?.startsWith(`${iri}#`))) {
    reads.push(address)
    const pin = new URL(address).searchParams.get('v')
    const historical = pin === selected.old.version || pin === oldPin
    if ((pin !== null && !historical && pin !== selected.latest.version) || address !== (pin === null ? iri : `${iri}?v=${pin}`)) {
      unexpected.push(address)
      return Response.json({error: 'Unknown contact selector'}, {status: 404})
    }
    const id = {id: iri, uid: account, path, version: pin, latest: pin === null}
    const fault = nextFaults.shift()
    const body = fault === 'stale'
      ? (historical ? selected.latest : selected.old)
      : (historical ? selected.old : selected.latest)
    return Response.json({json: {
      type: 'contact', id, version: fault === 'missing-version' ? undefined : body.version,
      contact: fault === 'wrong-record' ? {...body.contact, id: `${account}/z6BsNm8RN5wYU7`} : body.contact,
    }}, {headers: {'Cache-Control': 'private, no-store'}})
  }
  // A direct contact read must not fall back to a document, contact list, or metadata lookup.
  if (url.pathname.startsWith('/api/') && [...url.searchParams.values()].some((value) => value.includes(account))) {
    unexpected.push(`${req.method} ${url.pathname}${url.search}`)
    return Response.json({error: 'Unexpected request for the contact fixture'}, {status: 404})
  }
  return null
}
