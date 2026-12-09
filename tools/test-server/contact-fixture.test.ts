import {beforeEach, expect, test} from 'bun:test'
import {encode} from '@ipld/dag-cbor'
import {base58btc} from 'multiformats/bases/base58'
import {cidFromBytes} from '../../src/crypto/blob'
import {signContactName} from '../../src/crypto/contact'
import {contactOwners, contactSigners, contactSubject} from './contact-fixture'
import {handle} from './routes'

const origin = 'http://localhost:4790'
const control = (action: string, body = {}) => handle(new Request(`${origin}/contact-fixture/${action}`, {method: 'POST', body: JSON.stringify(body)}))
const read = async (owner = contactOwners[0]!) => {
  const res = await handle(new Request(`${origin}/api/AccountContacts?__value=${owner}`))
  expect(res.status).toBe(200)
  return (await res.json()).json
}
async function signed(fields: Record<string, unknown>, index = 0) {
  const signer = contactSigners[index]!
  const blob = {type: 'Contact', signer: await signer.getPublicKey(), sig: new Uint8Array(64), ts: 1700000000000, ...fields}
  blob.sig = await signer.sign(encode(blob))
  return encode(blob)
}
const publish = (data: Uint8Array) => handle(new Request(`${origin}/api/PublishBlobs`, {method: 'POST', body: encode({blobs: [{data}]})}))
const subject = base58btc.decode(contactSubject)
beforeEach(async () => { expect((await control('reset')).status).toBe(200) })

test('strict signed Contact create, rename, failure/retry and tombstone persist by owner', async () => {
  expect(await read()).toEqual([])
  const data = await signed({subject, name: 'Friend'})
  const response = await publish(data)
  expect(response.status).toBe(200)
  expect((await response.json()).json.cids).toEqual([cidFromBytes(data).toString()])
  const [first] = await read()
  expect(first).toMatchObject({account: contactOwners[0], subject: contactSubject, name: 'Friend'})
  expect(await read(contactOwners[1])).toEqual([])
  const id = first.id.split('/')[1]
  const rename = await signed({subject, id, account: base58btc.decode(contactOwners[0]!), name: 'Renamed'})
  await control('fail-once')
  expect((await publish(rename)).status).toBe(503)
  expect((await read())[0].name).toBe('Friend')
  expect((await publish(rename)).status).toBe(200)
  expect((await read())[0]).toMatchObject({id: first.id, name: 'Renamed'})
  expect((await publish(await signed({id, account: base58btc.decode(contactOwners[0]!)}))).status).toBe(200)
  expect(await read()).toEqual([])
  expect((await control('assert', {writes: 3, name: null})).status).toBe(200)
})

test('accepts the actual mobile signing builder and acknowledges its exact CID', async () => {
  const key = contactSigners[0]!
  const signer = {principal: await key.getPublicKey(), sign: (bytes: Uint8Array) => key.sign(bytes)}
  const first = await signContactName(signer, contactSubject, 'Mobile friend', 1700000000000)
  expect((await (await publish(first)).json()).json.cids).toEqual([cidFromBytes(first).toString()])
  const [previous] = await read()
  expect((await publish(await signContactName(signer, contactSubject, 'Mobile renamed', 1700000000001, previous))).status).toBe(200)
  expect((await publish(await signContactName(signer, contactSubject, '', 1700000000002, previous))).status).toBe(200)
  expect(await read()).toEqual([])
})

test('rejects wrong read shape, signatures, subjects, authority and blank aliases', async () => {
  expect((await handle(new Request(`${origin}/api/AccountContacts?id=${contactOwners[0]}`))).status).toBe(409)
  expect((await publish(await signed({subject, name: ' '}))).status).toBe(409)
  expect((await publish(await signed({subject: base58btc.decode(contactOwners[0]!), name: 'Wrong'}))).status).toBe(409)
  expect((await publish(await signed({subject, account: base58btc.decode(contactOwners[1]!), name: 'Wrong'}))).status).toBe(409)
  const tampered = await signed({subject, name: 'Friend'})
  tampered[tampered.length - 1] ^= 1
  expect((await publish(tampered)).status).toBe(409)
  expect((await publish(new Uint8Array([0xf7]))).status).toBe(409)
  expect((await control('assert', {writes: 0, name: null})).status).toBe(200)
})

test('rename reuses the id and removing a name preserves following', async () => {
  expect((await publish(await signed({subject, name: 'Friend', subscribe: {profile: true}}))).status).toBe(200)
  const [first] = await read()
  const id = first.id.split('/')[1]
  expect((await publish(await signed({subject, name: 'Duplicate'}))).status).toBe(409)
  expect((await publish(await signed({subject, id: 'not-the-id', name: 'Wrong'}))).status).toBe(409)
  expect((await publish(await signed({id}))).status).toBe(409)
  expect((await publish(await signed({subject, id, subscribe: {profile: true}}))).status).toBe(200)
  expect((await read())[0]).toMatchObject({id: first.id, name: '', subscribe: {profile: true}})
  expect((await publish(await signed({subject, name: 'Bob friend'}, 1))).status).toBe(200)
  expect((await read(contactOwners[1]))[0].name).toBe('Bob friend')
  expect((await read())[0].name).toBe('')
})
