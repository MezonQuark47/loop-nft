// Hash routes: #/ explore, #/c/<id> collection, #/create, #/mint[?c=<id>],
// #/mine, #/offers, #/check.

import { useEffect, useState } from 'react'

export type Route =
  | { page: 'explore' }
  | { page: 'collection'; id: string }
  | { page: 'create' }
  | { page: 'mint'; collectionId?: string }
  | { page: 'mine' }
  | { page: 'offers' }
  | { page: 'check' }

export function parse(hash: string): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?')
  const params = new URLSearchParams(query)
  const parts = path.split('/').filter(Boolean)
  if (parts[0] === 'c' && parts[1]) return { page: 'collection', id: decodeURIComponent(parts[1]) }
  if (parts[0] === 'create') return { page: 'create' }
  if (parts[0] === 'mint') return { page: 'mint', collectionId: params.get('c') ?? undefined }
  if (parts[0] === 'mine') return { page: 'mine' }
  if (parts[0] === 'offers') return { page: 'offers' }
  if (parts[0] === 'check') return { page: 'check' }
  return { page: 'explore' }
}

export function href(r: Route): string {
  switch (r.page) {
    case 'collection':
      return `#/c/${encodeURIComponent(r.id)}`
    case 'mint':
      return r.collectionId ? `#/mint?c=${encodeURIComponent(r.collectionId)}` : '#/mint'
    case 'explore':
      return '#/'
    default:
      return `#/${r.page}`
  }
}

export const go = (r: Route) => {
  window.location.hash = href(r)
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.hash))
  useEffect(() => {
    const on = () => {
      setRoute(parse(window.location.hash))
      window.scrollTo({ top: 0 })
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
