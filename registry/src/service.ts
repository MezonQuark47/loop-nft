// The registry's off-ledger API, independent of HTTP.
//
// Standard part (CIP-0056): registry info and instrument metadata, the transfer
// factory, and the choice contexts for accepting, rejecting and withdrawing a
// transfer offer. Wallets call these to move NFTs exactly as they move tokens.
//
// Own part (/nft/v1): the collection directory for creators, and public
// collection and token listings for galleries.
//
// Privacy: the admin sees every NFT, but no answer here names an owner or an
// NFT's contract id. A wallet already holds its own NFTs and their metadata.

import { sameTemplate, type Contract, type DisclosedContract } from './ledger.ts'
import {
  T,
  collectionNumber,
  type CollectionPayload,
  type DirectoryPayload,
  type NftPayload,
  type OfferPayload,
  type RegistryPayload,
} from './templates.ts'

/** What the service needs from the ledger, as the registry admin. */
export interface RegistryLedger {
  query<T>(party: string, templateIds: string[], withBlobs?: boolean): Promise<Contract<T>[]>
  activeContract<T>(party: string, contractId: string): Promise<Contract<T> | undefined>
}

export class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const REGISTRY_APIS = {
  'splice-api-token-metadata-v1': 1,
  'splice-api-token-holding-v1': 1,
  'splice-api-token-holding-v2': 1,
  'splice-api-token-transfer-instruction-v1': 1,
} as const

const INSTRUMENT_APIS = {
  'splice-api-token-holding-v1': 1,
  'splice-api-token-holding-v2': 1,
  'splice-api-token-transfer-instruction-v1': 1,
} as const

export type TransferAction = 'accept' | 'reject' | 'withdraw'

export interface ChoiceContext {
  choiceContextData: { values: Record<string, unknown> }
  disclosedContracts: DisclosedContract[]
}

export interface Page<T> {
  items: T[]
  nextPageToken?: string
}

const DEFAULT_PAGE = 25
const MAX_PAGE = 100

/** Validate a page size from a query string. */
export function pageSize(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_PAGE
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE) throw new HttpError(400, `pageSize must be an integer from 1 to ${MAX_PAGE}`)
  return n
}

/** Items after `token` (the last key of the previous page), `size` at most. */
function paginate<T>(sorted: T[], key: (t: T) => string, size: number, token?: string | null): Page<T> {
  let start = 0
  if (token) {
    const i = sorted.findIndex((t) => key(t) === token)
    if (i < 0) throw new HttpError(400, 'unknown pageToken')
    start = i + 1
  }
  const items = sorted.slice(start, start + size)
  const more = start + size < sorted.length
  return more ? { items, nextPageToken: key(items[items.length - 1]) } : { items }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface CollectionView {
  id: string
  name: string
  symbol: string
  description: string
  coverUri: string
  coverSha256: string
  royaltyBps: number
  creator: string
  maxSupply: number | null
  minted: number
  supply: number
  mintingOpen: boolean
  contractId: string
}

export interface TokenView {
  tokenId: string
  name: string
  mediaUri: string
  mediaSha256: string
  metadataUri: string | null
  metadataSha256: string | null
}

export class RegistryService {
  readonly admin: string
  private readonly ledger: RegistryLedger
  private readonly now: () => Date
  private readonly cacheMs: number
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>()

  constructor(ledger: RegistryLedger, admin: string, opts: { now?: () => Date; cacheMs?: number } = {}) {
    this.ledger = ledger
    this.admin = admin
    this.now = opts.now ?? (() => new Date())
    this.cacheMs = opts.cacheMs ?? 2000
  }

  // Ledger reads are shared for a moment so a burst of requests costs one query.
  private cached<V>(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.cache.get(key)
    const t = Date.now()
    if (hit && t - hit.at < this.cacheMs) return hit.value as Promise<V>
    const value = load()
    this.cache.set(key, { at: t, value })
    value.catch(() => this.cache.delete(key))
    return value
  }

  private collections(): Promise<Contract<CollectionPayload>[]> {
    return this.cached('collections', async () => {
      const rows = await this.ledger.query<CollectionPayload>(this.admin, [T.Collection])
      return rows
        .filter((c) => c.payload.admin === this.admin)
        .sort((a, b) => collectionNumber(a.payload.collectionId) - collectionNumber(b.payload.collectionId))
    })
  }

  private nfts(): Promise<Contract<NftPayload>[]> {
    return this.cached('nfts', async () => (await this.ledger.query<NftPayload>(this.admin, [T.Nft])).filter((n) => n.payload.admin === this.admin))
  }

  private async supplies(): Promise<Map<string, number>> {
    const counts = new Map<string, number>()
    for (const n of await this.nfts()) counts.set(n.payload.nft.collectionId, (counts.get(n.payload.nft.collectionId) ?? 0) + 1)
    return counts
  }

  private async findCollection(id: string): Promise<Contract<CollectionPayload>> {
    const c = (await this.collections()).find((c) => c.payload.collectionId === id)
    if (!c) throw new HttpError(404, `no instrument ${id} in this registry`)
    return c
  }

  // ---------- token metadata API ----------

  info() {
    return { adminId: this.admin, supportedApis: { ...REGISTRY_APIS } }
  }

  private instrumentOf(c: Contract<CollectionPayload>, supply: number) {
    return {
      id: c.payload.collectionId,
      name: c.payload.info.name,
      symbol: c.payload.info.symbol,
      totalSupply: String(supply),
      totalSupplyAsOf: this.now().toISOString(),
      decimals: 0,
      supportedApis: { ...INSTRUMENT_APIS },
    }
  }

  async listInstruments(size: number, token?: string | null) {
    const [collections, supplies] = await Promise.all([this.collections(), this.supplies()])
    const page = paginate(collections, (c) => c.payload.collectionId, size, token)
    return {
      instruments: page.items.map((c) => this.instrumentOf(c, supplies.get(c.payload.collectionId) ?? 0)),
      ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}),
    }
  }

  async instrument(id: string) {
    const [c, supplies] = await Promise.all([this.findCollection(id), this.supplies()])
    return this.instrumentOf(c, supplies.get(id) ?? 0)
  }

  // ---------- transfer instruction API ----------

  private async registryContract(): Promise<Contract<RegistryPayload> & { disclosed: DisclosedContract }> {
    const rows = await this.cached('registry', () => this.ledger.query<RegistryPayload>(this.admin, [T.Registry], true))
    const r = rows.find((r) => r.payload.admin === this.admin && r.disclosed)
    if (!r?.disclosed) throw new HttpError(503, 'this registry is not set up yet')
    return r as Contract<RegistryPayload> & { disclosed: DisclosedContract }
  }

  async transferFactory(body: unknown) {
    const args = isRecord(body) ? body.choiceArguments : undefined
    if (!isRecord(args)) throw new HttpError(400, 'choiceArguments is required')
    const transfer = args.transfer
    if (!isRecord(transfer) || !isRecord(transfer.instrumentId)) throw new HttpError(400, 'choiceArguments.transfer.instrumentId is required')
    if (args.expectedAdmin !== undefined && args.expectedAdmin !== this.admin) {
      throw new HttpError(400, `expectedAdmin does not match this registry's admin ${this.admin}`)
    }
    const { admin, id } = transfer.instrumentId
    if (admin !== this.admin || typeof id !== 'string') throw new HttpError(404, 'this registry does not manage that instrument')
    await this.findCollection(id)
    if (typeof transfer.sender !== 'string' || typeof transfer.receiver !== 'string') {
      throw new HttpError(400, 'choiceArguments.transfer needs a sender and a receiver')
    }
    const registry = await this.registryContract()
    return {
      factoryId: registry.contractId,
      transferKind: transfer.sender === transfer.receiver ? 'self' : 'offer',
      choiceContext: { choiceContextData: { values: {} }, disclosedContracts: [registry.disclosed] } satisfies ChoiceContext,
    }
  }

  /**
   * The receiver of an offer cannot see the NFTs locked in it, yet accepting
   * or rejecting archives them, so the context discloses them.
   */
  async transferChoiceContext(instructionId: string, _action: TransferAction): Promise<ChoiceContext> {
    const offer = await this.ledger.activeContract<OfferPayload>(this.admin, instructionId)
    if (!offer || !sameTemplate(offer.templateId, T.Offer) || offer.payload.admin !== this.admin) {
      throw new HttpError(404, 'no open NFT transfer offer with this id')
    }
    const locked = await Promise.all(offer.payload.lockedNftCids.map((cid) => this.ledger.activeContract<NftPayload>(this.admin, cid)))
    if (locked.some((c) => !c?.disclosed)) throw new HttpError(409, 'the offer changed while it was read; try again')
    return {
      choiceContextData: { values: {} },
      disclosedContracts: locked.map((c) => c!.disclosed!),
    }
  }

  // ---------- own API: directory and listings ----------

  async directory() {
    const rows = await this.cached('directory', () => this.ledger.query<DirectoryPayload>(this.admin, [T.Directory], true))
    const d = rows.find((r) => r.payload.admin === this.admin && r.disclosed)
    if (!d?.disclosed) throw new HttpError(503, 'this registry is not set up yet')
    return {
      contractId: d.contractId,
      templateId: d.templateId,
      creationOpen: d.payload.creationOpen,
      nextCollectionId: `col-${Number(d.payload.nextNumber)}`,
      disclosedContract: d.disclosed,
    }
  }

  private collectionView(c: Contract<CollectionPayload>, supply: number): CollectionView {
    const p = c.payload
    return {
      id: p.collectionId,
      name: p.info.name,
      symbol: p.info.symbol,
      description: p.info.description,
      coverUri: p.info.coverUri,
      coverSha256: p.info.coverSha256,
      royaltyBps: Number(p.info.royaltyBps),
      creator: p.creator,
      maxSupply: p.maxSupply === null ? null : Number(p.maxSupply),
      minted: Number(p.minted),
      supply,
      mintingOpen: p.mintingOpen,
      contractId: c.contractId,
    }
  }

  async listCollections(size: number, token?: string | null): Promise<Page<CollectionView>> {
    const [collections, supplies] = await Promise.all([this.collections(), this.supplies()])
    const page = paginate(collections, (c) => c.payload.collectionId, size, token)
    return { ...page, items: page.items.map((c) => this.collectionView(c, supplies.get(c.payload.collectionId) ?? 0)) }
  }

  async collection(id: string): Promise<CollectionView> {
    const [c, supplies] = await Promise.all([this.findCollection(id), this.supplies()])
    return this.collectionView(c, supplies.get(id) ?? 0)
  }

  /** The pieces of a collection that exist, without who holds them. */
  async listTokens(id: string, size: number, token?: string | null): Promise<Page<TokenView>> {
    await this.findCollection(id)
    const pieces = (await this.nfts())
      .map((n) => n.payload.nft)
      .filter((n) => n.collectionId === id)
      .sort((a, b) => Number(a.tokenId) - Number(b.tokenId))
    const page = paginate(pieces, (n) => n.tokenId, size, token)
    return {
      ...page,
      items: page.items.map((n) => ({
        tokenId: n.tokenId,
        name: n.name,
        mediaUri: n.mediaUri,
        mediaSha256: n.mediaSha256,
        metadataUri: n.metadataUri || null,
        metadataSha256: n.metadataSha256 || null,
      })),
    }
  }
}
