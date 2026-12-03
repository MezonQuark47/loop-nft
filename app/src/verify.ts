// Media is only shown after its bytes hash to the SHA-256 the ledger records.
// The page displays the very bytes it checked (an object URL), never a
// second download that could differ.

import { useEffect, useState } from 'react'
import { gatewayUrl } from './api.ts'

export type Verified =
  | { status: 'checking' }
  | { status: 'verified'; url: string; contentType: string; bytes: number }
  | { status: 'mismatch'; actual: string }
  | { status: 'unavailable'; reason: string }

const cache = new Map<string, Promise<Verified>>()

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', data as BufferSource))
}

async function download(url: string, cache: RequestCache): Promise<{ buf: ArrayBuffer; contentType: string } | { reason: string }> {
  let res: Response
  try {
    res = await fetch(url, { cache })
  } catch {
    return { reason: 'not reachable' }
  }
  if (!res.ok) return { reason: `HTTP ${res.status}` }
  return { buf: await res.arrayBuffer(), contentType: res.headers.get('content-type') ?? 'application/octet-stream' }
}

async function check(uri: string, expected: string): Promise<Verified> {
  const url = gatewayUrl(uri)
  if (!url) return { status: 'unavailable', reason: 'unsupported link' }
  let got = await download(url, 'default')
  if ('reason' in got) return { status: 'unavailable', reason: got.reason }
  let actual = await sha256Hex(got.buf)
  if (actual !== expected) {
    // Files are cached as immutable, so a wrong copy served once could stay
    // in the browser cache. Ask the network once more before giving up.
    const again = await download(url, 'reload')
    if ('reason' in again) return { status: 'mismatch', actual }
    got = again
    actual = await sha256Hex(got.buf)
    if (actual !== expected) return { status: 'mismatch', actual }
  }
  return { status: 'verified', url: URL.createObjectURL(new Blob([got.buf], { type: got.contentType })), contentType: got.contentType, bytes: got.buf.byteLength }
}

/** Fetches and checks once per link and hash; later callers share the result. */
export function verifyMedia(uri: string, sha256: string): Promise<Verified> {
  const key = `${sha256}|${uri}`
  let p = cache.get(key)
  if (!p) {
    p = check(uri, sha256)
    cache.set(key, p)
    // a failed download may succeed later; a mismatch never will
    p.then((v) => v.status === 'unavailable' && cache.delete(key))
  }
  return p
}

export function useVerified(uri: string | undefined | null, sha256: string | undefined | null): Verified {
  const [state, setState] = useState<Verified>({ status: 'checking' })
  useEffect(() => {
    let live = true
    setState({ status: 'checking' })
    if (!uri || !sha256) {
      setState({ status: 'unavailable', reason: 'no media' })
      return
    }
    verifyMedia(uri, sha256).then((v) => live && setState(v))
    return () => {
      live = false
    }
  }, [uri, sha256])
  return state
}

/** A verified metadata JSON document, parsed. */
export async function verifiedJson(uri: string, sha256: string): Promise<Record<string, unknown> | undefined> {
  const v = await verifyMedia(uri, sha256)
  if (v.status !== 'verified') return undefined
  try {
    return JSON.parse(await (await fetch(v.url)).text()) as Record<string, unknown>
  } catch {
    return undefined
  }
}
