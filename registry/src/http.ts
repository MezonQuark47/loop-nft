// HTTP front of the API.
//
// Registry (CIP-0056 standard plus own listings):
//   GET  /registry/metadata/v1/info
//   GET  /registry/metadata/v1/instruments[?pageSize&pageToken]
//   GET  /registry/metadata/v1/instruments/{instrumentId}
//   POST /registry/transfer-instruction/v1/transfer-factory
//   POST /registry/transfer-instruction/v1/{id}/choice-contexts/{accept|reject|withdraw}
//   GET  /nft/v1/directory
//   GET  /nft/v1/collections[?pageSize&pageToken]
//   GET  /nft/v1/collections/{id}
//   GET  /nft/v1/collections/{id}/tokens[?pageSize&pageToken]
// Media:
//   POST /media/v1/files            raw file body; answers its ipfs:// uri and sha256
//   GET  /ipfs/{cid}                the stored file
// Health:
//   GET  /healthz
//
// Errors follow the standard's shape: { "error": "..." }.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { MediaError, type MediaStore } from './media.ts'
import { HttpError, pageSize, type RegistryService, type TransferAction } from './service.ts'

const MAX_JSON_BODY = 64 * 1024
const MAX_ID = 512

/** A response that is not JSON, such as a stored file. */
export class RawResponse {
  readonly status: number
  readonly headers: Record<string, string>
  readonly body: Uint8Array
  constructor(status: number, headers: Record<string, string>, body: Uint8Array) {
    this.status = status
    this.headers = headers
    this.body = body
  }
}

export interface Route {
  method: 'GET' | 'POST'
  pattern: RegExp
  handle: (match: RegExpExecArray, url: URL, req: IncomingMessage) => Promise<unknown> | unknown
  /** HTTP status on success; 200 unless set. */
  status?: number
  /** When set, browsers may only call this route from these origins. */
  origins?: string[]
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? 0)
  if (declared > limit) throw new HttpError(413, 'request body too large')
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new HttpError(413, 'request body too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const raw = (await readBody(req, MAX_JSON_BODY)).toString('utf8')
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw new HttpError(400, 'request body is not valid JSON')
  }
}

export function idParam(raw: string): string {
  let id: string
  try {
    id = decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, 'malformed id in path')
  }
  if (!id || id.length > MAX_ID) throw new HttpError(400, 'invalid id in path')
  return id
}

export function registryRoutes(service: RegistryService): Route[] {
  const page = (url: URL) => [pageSize(url.searchParams.get('pageSize')), url.searchParams.get('pageToken')] as const
  return [
    { method: 'GET', pattern: /^\/healthz$/, handle: () => ({ ok: true }) },
    { method: 'GET', pattern: /^\/registry\/metadata\/v1\/info$/, handle: () => service.info() },
    { method: 'GET', pattern: /^\/registry\/metadata\/v1\/instruments$/, handle: (_m, url) => service.listInstruments(...page(url)) },
    { method: 'GET', pattern: /^\/registry\/metadata\/v1\/instruments\/([^/]+)$/, handle: (m) => service.instrument(idParam(m[1])) },
    {
      method: 'POST',
      pattern: /^\/registry\/transfer-instruction\/v1\/transfer-factory$/,
      handle: async (_m, _url, req) => service.transferFactory(await readJson(req)),
    },
    {
      method: 'POST',
      pattern: /^\/registry\/transfer-instruction\/v1\/([^/]+)\/choice-contexts\/(accept|reject|withdraw)$/,
      handle: async (m, _url, req) => {
        await readJson(req) // { meta, excludeDebugFields }: nothing in it changes the context
        return service.transferChoiceContext(idParam(m[1]), m[2] as TransferAction)
      },
    },
    { method: 'GET', pattern: /^\/nft\/v1\/directory$/, handle: () => service.directory() },
    { method: 'GET', pattern: /^\/nft\/v1\/collections$/, handle: (_m, url) => service.listCollections(...page(url)) },
    { method: 'GET', pattern: /^\/nft\/v1\/collections\/([^/]+)$/, handle: (m) => service.collection(idParam(m[1])) },
    { method: 'GET', pattern: /^\/nft\/v1\/collections\/([^/]+)\/tokens$/, handle: (m, url) => service.listTokens(idParam(m[1]), ...page(url)) },
  ]
}

export function mediaRoutes(store: MediaStore): Route[] {
  return [
    {
      method: 'POST',
      pattern: /^\/media\/v1\/files$/,
      status: 201,
      handle: async (_m, _url, req) => store.put(await readBody(req, store.maxFileBytes)),
    },
    {
      method: 'GET',
      pattern: /^\/ipfs\/([^/?#]+)$/,
      handle: async (m) => {
        const found = await store.get(m[1])
        if (!found) throw new HttpError(404, 'no such file here')
        return new RawResponse(
          200,
          {
            'content-type': found.meta.contentType,
            'content-length': String(found.bytes.length),
            'cache-control': 'public, max-age=31536000, immutable',
            etag: `"${found.meta.cid}"`,
            // Stored files are only ever shown, never run.
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
            'cross-origin-resource-policy': 'cross-origin',
          },
          found.bytes,
        )
      },
    },
  ]
}

export function handler(routes: Route[], log: (...args: unknown[]) => void = () => {}) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = routes.find((r) => r.pattern.test(url.pathname))
    const origin = req.headers.origin
    const corsOrigin = route?.origins ? (origin && route.origins.includes(origin) ? origin : '') : '*'
    const cors: Record<string, string> = corsOrigin
      ? {
          'access-control-allow-origin': corsOrigin,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
          ...(corsOrigin === '*' ? {} : { vary: 'origin' }),
        }
      : {}
    const send = (status: number, payload?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors })
      res.end(payload === undefined ? undefined : JSON.stringify(payload))
    }
    if (req.method === 'OPTIONS') return send(204)
    try {
      if (!route) throw new HttpError(404, 'not found')
      if (req.method !== route.method) throw new HttpError(405, `use ${route.method}`)
      // A browser page from elsewhere must not drive an origin-bound route.
      if (route.origins && origin && !route.origins.includes(origin)) throw new HttpError(403, 'this origin may not call this endpoint')
      const result = await route.handle(route.pattern.exec(url.pathname)!, url, req)
      if (result instanceof RawResponse) {
        res.writeHead(result.status, { ...result.headers, ...cors })
        return res.end(result.body)
      }
      send(route.status ?? 200, result)
    } catch (err) {
      if (err instanceof HttpError || err instanceof MediaError) return send(err.status, { error: err.message })
      // Ledger and file system details stay in the log; callers only learn that it failed.
      log('error', req.method, url.pathname, err instanceof Error ? err.message : err)
      send(502, { error: 'the request could not be completed; try again' })
    }
  }
}

export function serve(routes: Route[], port: number, log: (...args: unknown[]) => void = () => {}, host?: string): Promise<Server> {
  const server = createServer(handler(routes, log))
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)))
}
