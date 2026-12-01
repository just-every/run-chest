import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { digest } from '../blobs'
import { insist, type Row } from '../model'
import { snapshot } from '../store'
import { commit, fresh, maybe, next, where } from './repo'

export const commentModes = ['all', 'direct', 'none'] as const
type Mode = typeof commentModes[number]
export type CommentPreferences = { inApp: Mode; email: Mode }
type SavedPreferences = CommentPreferences & { person: string }
type Subscription = { item: string; person: string; following: boolean; muted: boolean; threads: string[] }

const preferencesKind = 'comment-preferences', subscriptionKind = 'comment-subscription'
const defaults: CommentPreferences = { inApp: 'all', email: 'all' }
const personKey = (email: string) => digest(new TextEncoder().encode(email))
const preferenceKey = (person: string) => `${preferencesKind}:${person}`
const subscriptionKey = (person: string, item: string) => `${subscriptionKind}:${person}:${item}`
const emptySubscription = (item: string, person: string): Subscription => ({ item, person, following: false, muted: false, threads: [] })

export async function commentPreferences(env: Bindings, email: string): Promise<CommentPreferences> {
 const saved = await maybe<SavedPreferences>(env, preferencesKind, preferenceKey(await personKey(email)))
 return saved ? { inApp: saved.payload.inApp, email: saved.payload.email } : defaults
}
export async function saveCommentPreferences(env: Bindings, s: Session, input: { inApp?: Mode; email?: Mode }) {
 insist(input.inApp && commentModes.includes(input.inApp) && input.email && commentModes.includes(input.email), 'invalid_comment_preferences')
 const person = s.operator.email, key = preferenceKey(await personKey(person)), old = await maybe<SavedPreferences>(env, preferencesKind, key)
 const choices = { inApp: input.inApp, email: input.email }, payload = { ...choices, person }
 await commit(env, s, [old ? { row: next(old, payload), previous: old } : { row: fresh(preferencesKind, payload, key) }])
 return choices
}
export async function commentSubscription(env: Bindings, email: string, item: string): Promise<Subscription> {
 return (await maybe<Subscription>(env, subscriptionKind, subscriptionKey(await personKey(email), item)))?.payload ?? emptySubscription(item, email)
}
export async function commentFollowers(env: Bindings, item: string) {
 return (await where<Subscription>(env, subscriptionKind, '$.item', item)).filter(r => r.payload.following).map(r => r.payload.person)
}
export async function saveCommentSubscription(env: Bindings, s: Session, item: string, thread: Row | null, action: unknown, fences: Row[]) {
 insist(action === 'mute' || action === 'unmute' || !thread && (action === 'follow' || action === 'unfollow'), 'invalid_comment_subscription')
 const person = s.operator.email, key = subscriptionKey(await personKey(person), item), old = await maybe<Subscription>(env, subscriptionKind, key)
 const payload = { ...(old?.payload ?? emptySubscription(item, person)) }
 if (thread) {
  payload.threads = action === 'mute' ? [...new Set([...payload.threads, thread.id])] : payload.threads.filter(id => id !== thread.id)
 } else if (action === 'follow' || action === 'unfollow') {
  payload.following = action === 'follow'
 } else {
  payload.muted = action === 'mute'
 }
 await commit(env, s, [old ? { row: next(old, payload), previous: old } : { row: fresh(subscriptionKind, payload, key) }], { fences: thread ? [...fences, thread] : fences })
 return { following: payload.following, muted: thread ? payload.threads.includes(thread.id) : payload.muted }
}

const unchanged = (row: Row | null, key: string) => row ? snapshot(row) : { sql: 'NOT EXISTS(SELECT 1 FROM chest_records WHERE id=?)', params: [key] }
export async function commentChannels(env: Bindings, email: string, item: string, thread: string, direct: boolean, requiresFollow = false) {
 const person = await personKey(email), prefsKey = preferenceKey(person), subKey = subscriptionKey(person, item)
 const [prefs, sub] = await Promise.all([maybe<SavedPreferences>(env, preferencesKind, prefsKey), maybe<Subscription>(env, subscriptionKind, subKey)])
 const muted = sub?.payload.muted || sub?.payload.threads.includes(thread)
 const enabled = (mode: Mode) => (!requiresFollow || sub?.payload.following === true) && !muted && (mode === 'all' || mode === 'direct' && direct)
 const settings = prefs?.payload ?? defaults
 // Commit against these exact settings, including absence, so a concurrent mute or preference change cannot be bypassed.
 const preconditions = [unchanged(prefs, prefsKey), unchanged(sub, subKey)].map(p => ({
  sql: `INSERT INTO chest_assert(ok) SELECT CASE WHEN (${p.sql}) THEN 1 ELSE 0 END`, params: p.params,
 }))
 return { inApp: enabled(settings.inApp), email: enabled(settings.email), preconditions }
}
