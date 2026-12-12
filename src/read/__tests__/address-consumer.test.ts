import {afterEach, expect, spyOn, test} from 'bun:test'
import {loadDocs} from '../load'
import {linkTarget} from '../ids'
import {openSite} from '../open-site'

const uid = 'z6MkuBbsB1HbSNXLvJCRCrPhimY6g7tzhr4qvcYKPuSZzhno'
const root = `hm://${uid}`
const d = `${root}/i/mobile-every-seed-address`
const v = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
const v2 = 'bafyreidvpdmrexn2bhhuyys2ha4qtmfmvk75dqyw3r2mzvevnealg44vre'
const server = 'https://consumer.test'
const doc = (version: string, name = version) => ({
  type: 'document',
  document: {version, metadata: {name}, content: [], authors: []},
})
let fetchSpy: ReturnType<typeof spyOn>
afterEach(() => fetchSpy?.mockRestore())

function transport(resource: (id: string) => unknown) {
  const reads: string[] = [],
    configs: string[] = [],
    chrome: [string, string][] = [],
    metadata: string[] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/hm/api/config') {
      configs.push(url.origin)
      return Response.json({registeredAccountUid: uid})
    }
    if (url.pathname === '/api/ResourceMetadata') metadata.push(url.searchParams.get('id')!)
    if (url.pathname === '/api/Resource') {
      const id = url.searchParams.get('id')!
      if (id === root) {
        chrome.push([url.origin, id])
        return Response.json({json: doc(v, 'Home')})
      }
      reads.push(id)
      return Response.json({json: resource(id)})
    }
    return Response.json({json: {results: []}})
  })
  return {reads, configs, chrome, metadata}
}

test('a pin loads the packed heads; latest-with-citation loads latest. Share takes the requested URL, not the lookup ID', async () => {
  const heads = `${v2}.${v}`
  const gateway = `https://GATEWAY.test:443/hm/${uid}/i/mobile-every-seed-address`
  const {reads, chrome, metadata} = transport((id) => doc(id.includes('?v=') ? `${v}.${v2}` : v2))
  const urls = [`${gateway}?%76=${heads}&q=a%2Bb&q=a+b`, `${d}?v=${v}&l`, d]
  const refs = urls.map((url) => decodeURIComponent(linkTarget(url, server).slice(3)))
  const pages = await loadDocs(server, refs)
  expect(reads).toEqual([`${d}?v=${heads}`, d, d])
  expect(chrome).toEqual([['https://gateway.test', root], [server, root], [server, root]])
  expect(metadata).toEqual([])
  expect(pages.map((p) => p.error)).toEqual(['', '', ''])
  expect(pages.map((p) => p.title)).toEqual([`${v}.${v2}`, v2, v2])
  expect(pages.map((p) => p.ref)).toEqual(refs)
  // DocScreen.shareDoc supplies page.shareUrl to the host; never resurrect a URL from returned metadata.
  expect(pages.map((p) => p.shareUrl)).toEqual(urls)
})

test('Retry compares CID identity across heads and encodings without changing the address for Share', async () => {
  const alt = 'zdpuB3EqYVZAsZsYX5XywjfhMeHSs1FoJgYJtywiQ4EvozfaU' // v in base58btc
  const pin = `${d}?v=${alt}.${v2}`
  const raw = `${pin}&tag=a%2fb`
  const versions = ['', 'not-a-cid', v, `${v}.${v}`, `${v2}.${v}`]
  const {reads, chrome, metadata} = transport(() => doc(versions.shift()!))
  for (let i = 0; i < 5; i++) {
    const [page] = await loadDocs(server, [raw])
    expect(page!.shareUrl).toBe(raw)
    if (i < 4) expect(page!.error).toContain('requested document version')
    else expect(page).toMatchObject({title: `${v2}.${v}`, error: ''})
    // The optional root is not requested until the selected body passes revision validation.
    expect(chrome).toEqual(i < 4 ? [] : [[server, root]])
  }
  expect(reads).toEqual(Array(5).fill(pin))
  expect(metadata).toEqual([])
})

test('failed pins retry the same requested address, never substitute a redirect, Home or latest body', async () => {
  const responses = [
    {type: 'not-found'},
    {type: 'redirect', redirectTarget: `hm://${uid}/new`},
    doc(v2),
    {type: 'document', document: {...doc(v).document, account: uid, path: ''}},
    doc(v),
  ]
  const {reads, configs, chrome, metadata} = transport(() => responses.shift())
  const url = `${d}?v=${v}`
  const ref = encodeURIComponent(url) // also accepted at the OS protocol boundary
  for (let i = 0; i < 5; i++) {
    const [page] = await loadDocs(server, [ref])
    expect(page!.ref).toBe(ref)
    expect(page!.shareUrl).toBe(url)
    if (i < 4) {
      expect(page!.error).not.toBe('')
      expect([page!.uid, page!.title, page!.blocks]).toEqual(['', '', []])
    } else expect(page!.title).toBe(v)
    expect(chrome).toEqual(i < 4 ? [] : [[server, root]])
  }
  expect(reads).toEqual([url, url, url, url, url])
  expect(metadata).toEqual([])
  expect(configs).toEqual([])
})

test('a TSID-shaped slug is resolved by resource type, not spelling', async () => {
  const raw = `hm://${uid}/z6KmsxQDfzDCeW?v=${v}`
  const responses = [{type: 'comment'}, {type: 'contact'}, doc(v)]
  const {reads, chrome, metadata} = transport(() => responses.shift())
  for (const type of ['comment', 'contact']) {
    const [page] = await loadDocs(server, [raw])
    expect(page).toMatchObject({shareUrl: raw, error: expect.stringContaining(type), title: '', blocks: []})
  }
  const [page] = await loadDocs(server, [raw])
  expect(page).toMatchObject({shareUrl: raw, error: '', title: v})
  expect(reads).toEqual([raw, raw, raw])
  expect(chrome).toEqual([[server, root]])
  expect(metadata).toEqual([])
})

test('a pinned contact refusal does not read latest, trust another record, or display arbitrary gateway errors', async () => {
  const tsid = 'z6BsNm8RN5wYU7'
  const raw = `hm://${uid}/${tsid}?v=${v}`
  const refusal = {type: 'error', id: {uid, path: [tsid]}, message: 'Unable to get resource with kind: contact'}
  const answers = [refusal, {...refusal, id: {uid, path: ['another']}}, {...refusal, message: 'unrelated'}]
  const {reads, chrome, metadata} = transport(() => answers.shift())
  for (const error of ['This server cannot display the requested contact record.', 'This document is unavailable (error).', 'This document is unavailable (error).']) {
    const [page] = await loadDocs(server, [raw])
    expect(page).toMatchObject({error, shareUrl: raw, title: '', blocks: []})
  }
  expect(reads).toEqual([raw, raw, raw])
  expect(chrome).toEqual([])
  expect(metadata).toEqual([])
})

test('a pin follows a republish chain, verifies the final version and stays at the mirror', async () => {
  const mirror = `hm://${uid}/mirror`
  const hop = `hm://${uid}/hop`
  const raw = `${mirror}?v=${v}`
  let returnedVersion = v2
  const {reads, chrome, metadata} = transport((id) => {
    const dest = id === raw ? hop : id === `${hop}?v=${v}` ? d : null
    return dest ? {type: 'redirect', republish: true, redirectTarget: {id: dest}} : doc(returnedVersion)
  })
  const [failed] = await loadDocs(server, [raw])
  expect(failed).toMatchObject({title: '', shareUrl: raw, error: expect.stringContaining('version')})
  expect(chrome).toEqual([])
  returnedVersion = v
  const [page] = await loadDocs(server, [raw])
  expect(page).toMatchObject({error: '', title: v, path: 'mirror', shareUrl: raw})
  const pins = [raw, `${hop}?v=${v}`, `${d}?v=${v}`]
  expect(reads).toEqual([...pins, ...pins])
  expect(chrome).toEqual([[server, root]])
  expect(metadata).toEqual([])
})

test('unsupported focus and views remain exact shareable addresses, never a substituted document', async () => {
  const {reads, chrome, metadata} = transport(() => doc(v))
  for (const url of [
    `${d}#Qrxw_QGI`,
    `${d}?v=${v}#Qrxw_QGI[0:6]`,
    `${d}?v=${v}&l#Qrxw_QGI+`,
    `${d}?panel=discussions/Qrxw_QGI`,
    `${d}/:profile`,
    `${d}/:future`,
    `https://qualifier.test/hm/${uid}/:future`,
  ]) {
    expect(openSite(url)).toEqual({url, error: ''})
    const href = linkTarget(url, server)
    expect(href.startsWith('/d/')).toBe(true)
    const ref = decodeURIComponent(href.slice(3))
    const [page] = await loadDocs(server, [ref])
    expect(page).toMatchObject({ref, shareUrl: url, uid: '', title: '', blocks: [], children: []})
    expect(page!.error).toMatch(/cannot/)
  }
  expect(reads).toEqual([d, `${d}?v=${v}`, d])
  expect(chrome).toEqual([])
  expect(metadata).toEqual([])
})

test('a scoped record must be a public comment on this document at the selected comment revision', async () => {
  const id = `${uid}/z6KmsxQDfzDCeW`
  const raw = `${d}/:comments/${id}?%76=${v}&tag=a%2fb`
  const c = {id, author: uid, version: v, targetVersion: v2, visibility: 'PUBLIC', targetAccount: uid,
    targetPath: '/i/mobile-every-seed-address', content: [{block: {type: 'Paragraph', text: 'Selected revision'}}]}
  const answers = [doc(v), ...[{id: 'wrong'}, {visibility: 'PRIVATE'}, {targetPath: '/other'},
    {version: v2, targetVersion: v}, {}].map(change => ({type: 'comment', comment: {...c, ...change}}))]
  const {reads, chrome, metadata} = transport(() => answers.shift())
  for (const message of ['unavailable', 'unavailable', 'unavailable', 'different document', 'requested comment version', '']) {
    const [page] = await loadDocs(server, [raw])
    expect(page!.shareUrl).toBe(raw)
    if (message) {
      expect(page!.error).toContain(message)
      expect(page!.commentRows).toEqual([])
    } else {
      expect(page).toMatchObject({error: '', commentId: id, commentTarget: d,
        commentRows: [expect.objectContaining({id, md: 'Selected revision'})]})
    }
  }
  expect(reads).toEqual(Array(6).fill(`hm://${id}?v=${v}`))
  expect(chrome).toEqual([])
  expect(metadata).toEqual([])
})

test('bare host submissions retain spelling; legacy plain refs still share gateway URLs', async () => {
  const {reads, configs, chrome, metadata} = transport(() => doc(v))
  const raw = `bare-consumer.test/i/mobile-every-seed-address?v=${v}`
  const {url: route} = openSite(raw)
  const [site, plain] = await loadDocs(server, [route, `${uid}/i/mobile-every-seed-address`])
  expect(site).toMatchObject({shareUrl: raw, server: 'https://bare-consumer.test', title: v})
  expect(plain).toMatchObject({shareUrl: `${server}/hm/${uid}/i/mobile-every-seed-address`, server, title: v})
  expect(configs).toEqual(['https://bare-consumer.test'])
  expect(reads).toEqual([d, `${d}?v=${v}`])
  expect(chrome).toEqual([[server, root], ['https://bare-consumer.test', root]])
  expect(metadata).toEqual([])
})
test('Share keeps literal spelling when the native URL item would need to encode an address component', async () => {
  transport(() => doc(v))
  const base = `/hm/${uid}/`
  for (const [address, shareAsUrl] of [
    [`https://reader.test${base}x#b[0:6]`, false],
    [`https://reader.test${base}x#b%5b0%3a6%5D`, true],
    [`https://reader.test${base}café?x=a+b`, false],
    [`https://reader.test${base}caf%C3%A9?q=[a]`, false],
    [`https://bücher.test${base}x`, false],
    [`http://[::1]:8080${base}caf%C3%A9?q=%5ba%5D`, true],
  ] as const) {
    const [page] = await loadDocs(server, [address])
    expect(page).toMatchObject({shareUrl: address, shareAsUrl})
  }
})

test('focused citation, attributes and contact read only their selected Resource on the opened gateway', async () => {
  const origin = 'https://focused-consumer.test'
  const docUrl = `${origin}/hm/${uid}/i/mobile-every-seed-address`
  const tsid = 'z6BsNm8RN5wYU7'
  const contactId = `${uid}/${tsid}`
  const contactUrl = `${origin}/hm/${contactId}?v=${v}`
  const reads: [string, string, string | null][] = []
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    const id = url.searchParams.get('id')
    reads.push([url.origin, url.pathname, id])
    if (id === `${d}?v=${v}` || id === `${root}?v=${v}`) return Response.json({json: {type: 'document', document: {
      ...doc(v).document,
      detachedBlocks: {navigation: {children: [{block: {type: 'Link', id: 'doc', link: d, text: 'Read'}}]}},
      content: [
        {block: {id: 'passage', type: 'Paragraph', text: 'Selected passage'}},
        {block: {id: 'other', type: 'Paragraph', text: 'Unrelated body'}},
      ],
    }}})
    if (id === `hm://${contactId}?v=${v}`) return Response.json({json: {
      type: 'contact', version: v, id: {uid, path: [tsid]},
      contact: {id: contactId, account: uid, name: 'Selected contact', subject: uid, signer: uid},
    }})
    return Response.json({json: {type: 'not-found'}})
  })
  const citation = `${docUrl}?v=${v}#passage[0:8]`
  const homeCitation = `${origin}/hm/${uid}?v=${v}#passage[0:8]`
  const attributes = `${docUrl}/:attributes?v=${v}`
  const [passage, attrs, contact, atHome] = await loadDocs(server, [citation, attributes, contactUrl, homeCitation])
  expect(passage).toMatchObject({error: '', shareUrl: citation, version: v, blocks: [{md: 'Selected'}], children: [], siteLinks: []})
  expect(attrs).toMatchObject({error: '', shareUrl: attributes, version: v, attributeRows: [{key: 'name', value: v}], blocks: [], siteLinks: []})
  expect(contact).toMatchObject({error: '', shareUrl: contactUrl, version: v, title: 'Selected contact', blocks: [], siteLinks: []})
  expect(atHome).toMatchObject({error: '', shareUrl: homeCitation, version: v, blocks: [{md: 'Selected'}], children: [], siteLinks: []})
  expect(reads).toEqual(
    [`${d}?v=${v}`, `${d}?v=${v}`, `hm://${contactId}?v=${v}`, `${root}?v=${v}`].map((id) => [origin, '/api/Resource', id]),
  )
})
