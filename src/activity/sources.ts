import type {Sources} from '../../app.contract'
import {loadScopedActivity} from './scoped'
import {checkNotificationServer, getNotificationServerOverride, notificationServerCandidate, saveNotificationServerOverride} from './server-settings'
import {signerFor} from '../identity'
import {resolveNotifyUrl, notificationRequest} from './client'
import {emptyPage, emailInput, present, type NotifyAction, type ActivityPage} from './model'

// A mutation returns the canonical snapshot. Hand it to its immediate resource refresh once,
// so a successful write never depends on a second HTTP request to become visible.
const committed = new Map<string, {page?: ActivityPage}>()
const scopeKey = (server: string, account: string, url: string, generation: number) =>
  JSON.stringify([server, account, url, generation])
const message = (e: unknown, fallback: string) => e instanceof Error ? e.message : fallback

/** Exact sources for the currently selected identity's inbox and email configuration. */
export const sources: Partial<Sources> = {
  scopedActivityLoad: (args) => loadScopedActivity(...args),
  activityServerConfig: async ([server, account, generation], store) => {
    const result = {server, account, generation, defaultUrl: '', overrideUrl: '', effectiveUrl: '', error: ''}
    if (!account) return result
    try {
      result.defaultUrl = await resolveNotifyUrl(server)
    } catch (e) {
      result.error = message(e, 'Could not discover the default notification server.')
    }
    try {
      result.overrideUrl = getNotificationServerOverride(store, account) || ''
      result.effectiveUrl = result.overrideUrl || result.defaultUrl
    } catch (e) {
      // Unreadable settings might contain an override. Do not route to the default instead.
      result.error = message(e, 'Could not read notification server settings.')
    }
    return result
  },
  activityCheckServer: async ([visit, account, server, generation, input]) => {
    const result = {visit, account, server, generation, input, candidate: '', error: ''}
    try {
      result.candidate = await checkNotificationServer(input) || ''
    } catch (e) {
      result.error = message(e, 'Could not check the notification server.')
    }
    return result
  },
  activityCommitServer: async ([visit, account, server, generation, input, candidate], store) => {
    const result = {visit, account, server, generation, input, candidate, error: ''}
    try {
      // Contract checked edit ownership before invoking this source. Do not yield before saving.
      if ((notificationServerCandidate(input) || '') !== candidate) throw new Error('Check the server address again.')
      saveNotificationServerOverride(store, account, candidate || null)
    } catch (e) {
      result.error = message(e, 'Could not save the notification server.')
    }
    return result
  },
  activityLoad: async ([server, account, active, offset, effectiveUrl, generation, now], store) => {
    if (!active) return emptyPage(server, '', effectiveUrl, generation)
    const signer = account ? signerFor(store, account) : null
    if (!signer) return emptyPage(server, account, effectiveUrl, generation)
    if (!effectiveUrl) throw new Error('No notification server is available.')
    const key = scopeKey(server, account, effectiveUrl, generation)
    const saved = committed.get(key)?.page
    if (saved) {
      committed.delete(key)
      return saved
    }
    return present(await notificationRequest(effectiveUrl, signer, now), server, offset, effectiveUrl, generation)
  },
  activityApply: async ([server, account, kind, value, eventAt, now, offset, effectiveUrl, generation], store) => {
    const key = scopeKey(server, account, effectiveUrl, generation)
    const slot: {page?: ActivityPage} = {}
    try {
      if (!effectiveUrl) throw new Error('No notification server is available.')
      const signer = signerFor(store, account)
      if (!signer) throw new Error('Choose an identity to manage activity.')
      let action: NotifyAction
      if (kind === 'set-config') action = {type: kind, email: emailInput(value), createdAtMs: now}
      else if (kind === 'mark-event-read') action = {type: kind, eventId: value, eventAtMs: eventAt}
      else if (kind === 'mark-all-read') action = {type: kind, markAllReadAtMs: now}
      else if (kind === 'resend-config-verification') action = {type: kind, createdAtMs: now}
      else if (kind === 'remove-config') action = {type: kind}
      else throw new Error('Unknown notification action.')
      committed.delete(key)
      committed.set(key, slot)
      if (committed.size > 16) committed.delete(committed.keys().next().value!)
      const snapshot = await notificationRequest(effectiveUrl, signer, now, [action])
      const page = present(snapshot, server, offset, effectiveUrl, generation)
      // Overlapping or evicted writes can finish later; only the newest slot is reachable.
      slot.page = page
      return {ok: true, error: '', page}
    } catch (e) {
      if (committed.get(key) === slot) committed.delete(key)
      return {
        ok: false,
        error: e instanceof Error ? e.message : 'Could not update notifications.',
        page: emptyPage(server, account, effectiveUrl, generation),
      }
    }
  },
}
