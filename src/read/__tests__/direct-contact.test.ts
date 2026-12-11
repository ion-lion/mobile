import {afterEach, expect, spyOn, test} from 'bun:test'
import {base58btc} from 'multiformats/bases/base58'
import {CID} from 'multiformats/cid'
import {loadDocs} from '../load'

// Seed #1610 signed fixture: ion-lion/seed@4447f8f/evidence/read14-contact/wire/fixture.json.
const account = 'z6MkvFrq593SZ3QNsAgXdsHC2CJGrrwUdwxY2EdRGaT4UbYj'
const subject = 'z6MkinDD3TSLdyjmPK4Pg11sCePbbjtTQorXQfNzRYjiV2Qe'
const tsid = 'z63DQXDJMDZojw'
const id = `${account}/${tsid}`
const historical = 'bafy2bzacebwifnbf3trq65u7rayrrfhwel5hcqqwoeva3bwy47j4s7i5tfrgs'
const latest = 'bafy2bzacec2mnkmrmxnxn5l6emiqvcc4xor6violqupowgaodkkkvl3aqcsa6'
const iri = `hm://${id}`
const origin = 'https://contact.test'
const gateway = `https://CONTACT.test:443/hm/${id}`
const createTime = {seconds: 1700000000, nanos: 123000000}
const updateTime = {seconds: 1700000002, nanos: 123000000}

function wire(selected: 'old' | 'new', pin: string | null = null) {
  const old = selected === 'old'
  return {
    type: 'contact', id: {id: iri, uid: account, path: [tsid], version: pin, latest: pin === null},
    version: old ? historical : latest,
    contact: {
      id, name: old ? 'Read14 historical contact' : 'Read14 current contact', account, subject, signer: account,
      createTime, updateTime: old ? createTime : updateTime, subscribe: old ? {site: true} : {profile: true},
    },
  }
}

let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

function replies(pick: (id: string) => unknown, site = origin) {
  const reads: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    expect(url.origin).toBe(site)
    expect(url.pathname).toBe('/api/Resource')
    const lookup = url.searchParams.get('id')!
    reads.push(lookup)
    return Response.json({json: pick(lookup)})
  })
  return reads
}

function fields(page: Awaited<ReturnType<typeof loadDocs>>[number]) {
  return Object.fromEntries(page.contactRows.map(({key, value}) => [key, value]))
}

test('one Resource lookup selects historical, edited and latest contact records without document or list reads', async () => {
  const reads = replies((lookup) => {
    const pin = new URL(lookup).searchParams.get('v')
    return wire(pin === historical ? 'old' : 'new', pin)
  })
  const urls = [`${gateway}?%76=${historical}&tag=%2f`, `${gateway}?v=${latest}`, gateway, `${gateway}?v=${historical}&l`]
  const pages = await loadDocs('https://configured.test', urls)
  expect(reads).toEqual([`${iri}?v=${historical}`, `${iri}?v=${latest}`, iri, iri])
  for (const [i, page] of pages.entries()) {
    const old = i === 0
    const version = old ? historical : latest
    expect(page).toMatchObject({error: '', uid: '', path: '', blocks: [], bookmarkUrl: '', shareUrl: urls[i], shareAsUrl: false, version})
    expect(fields(page)).toEqual({
      id, name: old ? 'Read14 historical contact' : 'Read14 current contact', account, subject, signer: account, version,
      createTime: '2023-11-14T22:13:20.123Z', updateTime: old ? '2023-11-14T22:13:20.123Z' : '2023-11-14T22:13:22.123Z',
      [old ? 'subscribe.site' : 'subscribe.profile']: 'true',
    })
  }
})

test('pin verification compares CID identity but shows the actual returned encoding and only supplied flags', async () => {
  const pin = CID.parse(historical).toString(base58btc)
  const record = wire('old', pin)
  const site = 'https://alternate-pin.test'
  const reads = replies(() => ({...record, contact: {...record.contact, signer: subject,
    createTime: {seconds: 1700000000, nanos: 123456789}, updateTime: undefined, subscribe: {profile: false}}}), site)
  const url = `${iri}?v=${pin}`
  const [page] = await loadDocs(site, [url])
  expect(reads).toEqual([url])
  expect(page).toMatchObject({error: '', shareUrl: url, version: historical})
  expect(fields(page!)).toMatchObject({signer: subject, version: historical, createTime: '2023-11-14T22:13:20.123456789Z', 'subscribe.profile': 'false'})
  expect(fields(page!)).not.toHaveProperty('updateTime')
  expect(fields(page!)['subscribe.site']).toBeUndefined()
})

test('refusal, malformed selections and mismatched pins never substitute older, newer or unrelated bodies; Retry keeps the exact address', async () => {
  const record = wire('old', historical)
  const site = 'https://retry-contact.test'
  const raw = `HTTPS://RETRY-CONTACT.test:443/hm/${id}?tag=a%2fb&%76=${historical}`
  const answers = [
    {type: 'error', id: record.id, message: 'Unable to get resource with kind: contact'},
    {...record, version: undefined}, // id.version is only an echo of the request.
    {...record, version: 'unreadable'},
    {...record, version: `${historical}.${latest}`},
    {...record, version: latest},
    {...record, id: {...record.id, uid: subject}},
    {...record, id: {...record.id, path: ['another-record']}},
    {...record, contact: {...record.contact, account: subject}},
    {...record, contact: {...record.contact, id: `${account}/another-record`}},
    {...record, contact: {...record.contact, updateTime: {seconds: 1, nanos: 1000000000}}},
    record,
  ]
  const reads = replies(() => answers.shift(), site)
  for (const error of [
    'This server cannot display the requested contact record.',
    ...Array(3).fill('The server did not identify the selected contact version.'),
    'The server did not return the requested contact version.',
    ...Array(4).fill('The server did not return the requested contact record.'),
    'The server returned an unreadable contact record.',
  ]) {
    const [page] = await loadDocs('https://configured.test', [raw])
    expect(page).toMatchObject({error, shareUrl: raw, shareAsUrl: false, title: '', version: '', contactRows: [], blocks: []})
  }
  const [retried] = await loadDocs('https://configured.test', [raw])
  expect(retried).toMatchObject({error: '', shareUrl: raw, shareAsUrl: false, title: record.contact.name, version: historical})
  expect(reads).toEqual(Array(11).fill(`${iri}?v=${historical}`))
})

test('contact fragments and multi-head pins stay shareable errors, not broadened reads', async () => {
  const site = 'https://contact-selectors.test'
  const reads = replies(() => wire('old'), site)
  const fragment = `${iri}?v=${historical}#block`
  const heads = `${iri}?v=${historical}.${latest}`
  const pages = await loadDocs(site, [fragment, heads])
  expect(pages).toMatchObject([
    {error: 'This reader cannot display a contact fragment.', shareUrl: fragment, contactRows: []},
    {error: 'This reader cannot display that contact version selector.', shareUrl: heads, contactRows: []},
  ])
  expect(reads).toEqual([`${iri}?v=${historical}`, heads])
})

test.each([
  [historical.toUpperCase(), historical, 'upper-pin'],
  [historical, historical.toUpperCase(), 'upper-response'],
  [historical, CID.parse(historical).toString(base58btc), 'base58-response'],
])('forwards an equivalent pin %s unchanged and displays the selected encoding %s', async (pin, selected, fixture) => {
  const site = `https://${fixture}.contact-spelling.test`
  const reads = replies(() => ({...wire('old', pin), version: selected}), site)
  const url = `${iri}?v=${pin}`
  const [page] = await loadDocs(site, [url])
  expect(reads).toEqual([url])
  expect(page).toMatchObject({error: '', version: selected, shareUrl: url})
  expect(fields(page!).version).toBe(selected)
})

test('rejects a padded selected contact CID even on a latest read', async () => {
  const site = 'https://contact-padding.test'
  const reads = replies(() => ({...wire('old'), version: `${historical}=`}), site)
  const [page] = await loadDocs(site, [iri])
  expect(reads).toEqual([iri])
  expect(page).toMatchObject({error: 'The server did not identify the selected contact version.', shareUrl: iri, contactRows: []})
})

test('never shows a contact for a padded exact pin', async () => {
  const site = 'https://contact-padded-pin.test'
  replies(() => wire('old'), site)
  const url = `${iri}?v=${historical}=`
  const [page] = await loadDocs(site, [url])
  expect(page!.error).not.toBe('')
  expect(page).toMatchObject({shareUrl: url, contactRows: []})
})
