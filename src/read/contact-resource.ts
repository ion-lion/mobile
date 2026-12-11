// Seed's /api/Resource contact result has the selected blob CID at the top level, not in id.version.
import type {CID} from 'multiformats/cid'
import {parseRevisionCid} from './revision-cid'

const unreadable = () => new Error('The server returned an unreadable contact record.')

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function utcTime(value: unknown): string {
  const {seconds, nanos} = object(value) ?? {}
  // The gateway converts protobuf Timestamp to numeric seconds and nanos. Preserve sub-millisecond precision.
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < -62135596800 || seconds > 253402300799 ||
      typeof nanos !== 'number' || !Number.isInteger(nanos) || nanos < 0 || nanos > 999999999) throw unreadable()
  const fraction = String(nanos).padStart(9, '0').replace(/0+$/, '')
  return new Date(seconds * 1000).toISOString().replace('.000Z', fraction ? `.${fraction}Z` : 'Z')
}

function contactRevision(value: unknown): CID | null {
  // Seed #1610 requires a single unpadded CID for a contact revision.
  if (typeof value !== 'string' || !value || value.includes('.') || value.includes('=')) return null
  try {
    return parseRevisionCid(value)
  } catch {
    return null
  }
}

export function selectedContact(resource: unknown, account: string, tsid: string, pin?: string) {
  const result = object(resource)
  const id = object(result?.id)
  const contact = object(result?.contact)
  if (result?.type !== 'contact' || !contact || !id) throw unreadable()
  if (id.uid !== account || !Array.isArray(id.path) || id.path.length !== 1 || id.path[0] !== tsid ||
      contact.account !== account || contact.id !== `${account}/${tsid}`)
    throw new Error('The server did not return the requested contact record.')
  const {version} = result
  const cid = contactRevision(version)
  if (typeof version !== 'string' || !cid) throw new Error('The server did not identify the selected contact version.')
  if (pin && !cid.equals(contactRevision(pin))) throw new Error('The server did not return the requested contact version.')

  const {name, subject, signer, createTime, updateTime, subscribe} = contact
  if (typeof name !== 'string' || typeof subject !== 'string' || !subject || typeof signer !== 'string' || !signer) throw unreadable()
  const contactRows = [
    {key: 'name', value: name},
    {key: 'id', value: contact.id},
    {key: 'account', value: contact.account},
    {key: 'subject', value: subject},
    {key: 'signer', value: signer},
    {key: 'version', value: version},
  ]
  if (createTime !== undefined) contactRows.push({key: 'createTime', value: utcTime(createTime)})
  if (updateTime !== undefined) contactRows.push({key: 'updateTime', value: utcTime(updateTime)})
  if (subscribe !== undefined) {
    const flags = object(subscribe)
    if (!flags) throw unreadable()
    for (const key of ['site', 'profile']) {
      const value = flags[key]
      if (value === undefined) continue
      if (typeof value !== 'boolean') throw unreadable()
      contactRows.push({key: `subscribe.${key}`, value: String(value)})
    }
  }
  return {title: name || 'Contact', version, contactRows}
}
