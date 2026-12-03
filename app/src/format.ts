// Small display helpers.

/** "alice::1220ab..." -> "alice · 1220ab…f219" */
export function shortParty(party: string): string {
  const [hint, ns = ''] = party.split('::')
  return ns ? `${hint} · ${ns.slice(0, 6)}…${ns.slice(-4)}` : hint
}

export const shortHash = (h: string, head = 6, tail = 4) => (h.length > head + tail + 1 ? `${h.slice(0, head)}…${h.slice(-tail)}` : h)

export const shortUri = (u: string) => (u.length > 30 ? `${u.slice(0, 18)}…${u.slice(-8)}` : u)

export const plateNo = (tokenId: string) => `No. ${tokenId.padStart(3, '0')}`

export function timeLeft(iso: string, now = Date.now()): string {
  const ms = new Date(iso).getTime() - now
  if (!Number.isFinite(ms)) return ''
  if (ms <= 0) return 'expired'
  const h = Math.floor(ms / 3600_000)
  if (h >= 48) return `${Math.floor(h / 24)} days left`
  if (h >= 1) return `${h} h left`
  return `${Math.max(1, Math.floor(ms / 60_000))} min left`
}

export const bytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

// Control, zero-width and direction-changing characters can disguise a name;
// the ledger refuses them, so the app catches them first.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/

export const hasHidden = (t: string, allowNewline = false) => HIDDEN.test(allowNewline ? t.replace(/\n/g, '') : t)

/** Mirrors the ledger's checks on display text, so a mint is not refused late. */
export function textProblem(t: string, max: number): string | undefined {
  if (!t) return 'required'
  if (t !== t.trim()) return 'no spaces at the start or end'
  if (t.length > max) return `at most ${max} characters`
  if (hasHidden(t)) return 'contains hidden characters'
  return undefined
}

export function descriptionProblem(t: string, max: number): string | undefined {
  if (t.length > max) return `at most ${max} characters`
  if (hasHidden(t, true)) return 'contains hidden characters'
  return undefined
}

export const symbolProblem = (s: string) => (/^[A-Za-z0-9._-]{1,16}$/.test(s) ? undefined : '1-16 letters, digits, . _ or -')
