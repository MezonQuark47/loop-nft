// HTTP front of the registry service.
//
//   GET  /registry/metadata/v1/info
//   GET  /registry/metadata/v1/instruments[?pageSize&pageToken]
//   GET  /registry/metadata/v1/instruments/{instrumentId}
//   POST /registry/transfer-instruction/v1/transfer-factory
//   POST /registry/transfer-instruction/v1/{id}/choice-contexts/{accept|reject|withdraw}
//   GET  /nft/v1/directory
//   GET  /nft/v1/collections[?pageSize&pageToken]
//   GET  /nft/v1/collections/{id}
//   GET  /nft/v1/collections/{id}/tokens[?pageSize&pageToken]
//   GET  /healthz
//
// Errors follow the standard's shape: { "error": "..." }.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { HttpError, pageSize, type RegistryService, type TransferAction } from './service.ts'

const MAX_BODY = 64 * 1024
const MAX_ID = 512

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new HttpError(413, 'request body too large')
    chunks.push(chunk as Buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw new HttpError(400, 'request body is not valid JSON')
  }
}

function idParam(raw: string): string {
  let id: string
  try {
    id = decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, 'malformed id in path')
  }
  if (!id || id.length > MAX_ID) throw new HttpError(400, 'invalid id in path')
  return id
}

type Route = (match: RegExpExecArray, url: URL, req: IncomingMessage) => Promise<unknown> | unknown

export function routes(service: RegistryService): Array<[string, RegExp, Route]> {
  const page = (url: URL) => [pageSize(url.searchParams.get('pageSize')), url.searchParams.get('pageToken')] as const
  return [
    ['GET', /^\/healthz$/, () => ({ ok: true })],
    ['GET', /^\/registry\/metadata\/v1\/info$/, () => service.info()],
    ['GET', /^\/registry\/metadata\/v1\/instruments$/, (_m, url) => service.listInstruments(...page(url))],
    ['GET', /^\/registry\/metadata\/v1\/instruments\/([^/]+)$/, (m) => service.instrument(idParam(m[1]))],
    ['POST', /^\/registry\/transfer-instruction\/v1\/transfer-factory$/, async (_m, _url, req) => service.transferFactory(await readJson(req))],
    [
      'POST',
      /^\/registry\/transfer-instruction\/v1\/([^/]+)\/choice-contexts\/(accept|reject|withdraw)$/,
      async (m, _url, req) => {
        await readJson(req) // { meta, excludeDebugFields }: nothing in it changes the context
        return service.transferChoiceContext(idParam(m[1]), m[2] as TransferAction)
      },
    ],
    ['GET', /^\/nft\/v1\/directory$/, () => service.directory()],
    ['GET', /^\/nft\/v1\/collections$/, (_m, url) => service.listCollections(...page(url))],
    ['GET', /^\/nft\/v1\/collections\/([^/]+)$/, (m) => service.collection(idParam(m[1]))],
    ['GET', /^\/nft\/v1\/collections\/([^/]+)\/tokens$/, (m, url) => service.listTokens(idParam(m[1]), ...page(url))],
  ]
}

export function handler(service: RegistryService, log: (...args: unknown[]) => void = () => {}) {
  const table = routes(service)
  return async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, payload?: unknown) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'cache-control': 'no-store',
      })
      res.end(payload === undefined ? undefined : JSON.stringify(payload))
    }
    if (req.method === 'OPTIONS') return send(204)
    const url = new URL(req.url ?? '/', 'http://localhost')
    try {
      for (const [method, pattern, route] of table) {
        const m = pattern.exec(url.pathname)
        if (!m) continue
        if (req.method !== method) throw new HttpError(405, `use ${method}`)
        return send(200, await route(m, url, req))
      }
      throw new HttpError(404, 'not found')
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.message })
      // Ledger details stay in the log; callers only learn that it failed.
      log('error', req.method, url.pathname, err instanceof Error ? err.message : err)
      send(502, { error: 'the ledger could not be read; try again' })
    }
  }
}

export function serve(service: RegistryService, port: number, log: (...args: unknown[]) => void = () => {}): Promise<Server> {
  const server = createServer(handler(service, log))
  return new Promise((resolve) => server.listen(port, () => resolve(server)))
}
