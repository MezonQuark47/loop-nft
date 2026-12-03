// Media storage for NFT pictures, videos and metadata JSON.
//
// Every file is addressed by its IPFS CID, computed here with the
// `unixfs-v1-2025` profile (IPIP-499), so any IPFS implementation that uses
// the same profile derives the same CID. The ledger records `ipfs://<cid>`
// and the file's SHA-256. Files are kept on local disk for now; pinning them
// to IPFS or mirroring them to a CDN later changes where they are served
// from, never what the ledger says.
//
// Only formats a browser shows inertly are accepted: PNG, JPEG, GIF, WebP,
// MP4 and metadata JSON. SVG and HTML are refused because they can carry
// scripts.

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MemoryBlockstore } from 'blockstore-core/memory'
import { importBytes } from 'ipfs-unixfs-importer'
import { CID } from 'multiformats/cid'

export const MEDIA_TYPES = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  json: 'application/json',
} as const

export type MediaType = (typeof MEDIA_TYPES)[keyof typeof MEDIA_TYPES]

export class MediaError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x)
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))

/** The file's type from its first bytes; what the uploader claims is ignored. */
export function sniffType(b: Uint8Array): MediaType | undefined {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return MEDIA_TYPES.png
  if (startsWith(b, [0xff, 0xd8, 0xff])) return MEDIA_TYPES.jpeg
  if (startsWith(b, ascii('GIF87a')) || startsWith(b, ascii('GIF89a'))) return MEDIA_TYPES.gif
  if (startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8)) return MEDIA_TYPES.webp
  if (startsWith(b, ascii('ftyp'), 4) && ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V '].some((brand) => startsWith(b, ascii(brand), 8))) return MEDIA_TYPES.mp4
  const first = b.find((x) => x !== 0x20 && x !== 0x09 && x !== 0x0a && x !== 0x0d)
  if (first === 0x7b) return MEDIA_TYPES.json // '{'
  return undefined
}

const MAX_METADATA_BYTES = 64 * 1024
const isMediaUri = (u: unknown) => typeof u === 'string' && /^(ipfs|https|ar):\/\/[\x21-\x7e]+$/.test(u) && u.length <= 512

/**
 * NFT metadata in the common shape: name, optional description, image and
 * attributes. Anything else is refused so the stored JSON stays predictable.
 */
export function checkMetadata(bytes: Uint8Array): void {
  if (bytes.length > MAX_METADATA_BYTES) throw new MediaError(413, 'metadata JSON is larger than 64 KiB')
  let doc: unknown
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new MediaError(400, 'metadata is not valid UTF-8 JSON')
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new MediaError(400, 'metadata must be a JSON object')
  const m = doc as Record<string, unknown>
  const allowed = new Set(['name', 'description', 'image', 'animation_url', 'external_url', 'attributes'])
  for (const k of Object.keys(m)) if (!allowed.has(k)) throw new MediaError(400, `metadata field "${k}" is not supported`)
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 128) throw new MediaError(400, 'metadata needs a name of 1-128 characters')
  if (m.description !== undefined && (typeof m.description !== 'string' || m.description.length > 2000)) throw new MediaError(400, 'description must be text of at most 2000 characters')
  for (const k of ['image', 'animation_url', 'external_url']) {
    if (m[k] !== undefined && !isMediaUri(m[k])) throw new MediaError(400, `${k} must be an ipfs://, https:// or ar:// link`)
  }
  if (m.attributes !== undefined) {
    if (!Array.isArray(m.attributes) || m.attributes.length > 50) throw new MediaError(400, 'attributes must be a list of at most 50 entries')
    for (const a of m.attributes) {
      const ok =
        typeof a === 'object' && a !== null && !Array.isArray(a) &&
        typeof (a as { trait_type?: unknown }).trait_type === 'string' &&
        ((a as { trait_type: string }).trait_type.length <= 64) &&
        ['string', 'number'].includes(typeof (a as { value?: unknown }).value) &&
        String((a as { value: unknown }).value).length <= 128 &&
        Object.keys(a).every((k) => k === 'trait_type' || k === 'value')
      if (!ok) throw new MediaError(400, 'each attribute is { "trait_type": text, "value": text or number }')
    }
  }
}

/** IPFS CIDv1 of the bytes under the unixfs-v1-2025 profile, base32. */
export async function ipfsCid(bytes: Uint8Array): Promise<string> {
  const result = await importBytes(bytes, new MemoryBlockstore(), { profile: 'unixfs-v1-2025' })
  return result.cid.toString()
}

/** A CID string we created, or undefined; also guards file paths. */
export function parseCid(s: string): string | undefined {
  if (!/^b[a-z2-7]{20,100}$/.test(s)) return undefined
  try {
    const cid = CID.parse(s)
    return cid.version === 1 && cid.toString() === s ? s : undefined
  } catch {
    return undefined
  }
}

export interface StoredMedia {
  cid: string
  uri: string
  sha256: string
  size: number
  contentType: MediaType
}

export class MediaStore {
  readonly dir: string
  readonly maxFileBytes: number
  readonly maxStoreBytes: number
  private used?: number

  constructor(dir: string, opts: { maxFileBytes?: number; maxStoreBytes?: number } = {}) {
    this.dir = dir
    this.maxFileBytes = opts.maxFileBytes ?? 15 * 1024 * 1024
    this.maxStoreBytes = opts.maxStoreBytes ?? 2 * 1024 * 1024 * 1024
  }

  private async usedBytes(): Promise<number> {
    if (this.used !== undefined) return this.used
    try {
      this.used = JSON.parse(await readFile(join(this.dir, 'usage.json'), 'utf8')).bytes as number
    } catch {
      this.used = 0
    }
    return this.used
  }

  async put(bytes: Uint8Array): Promise<StoredMedia> {
    if (!bytes.length) throw new MediaError(400, 'the file is empty')
    if (bytes.length > this.maxFileBytes) throw new MediaError(413, `files are limited to ${Math.floor(this.maxFileBytes / 1024 / 1024)} MiB`)
    const contentType = sniffType(bytes)
    if (!contentType) throw new MediaError(415, 'only PNG, JPEG, GIF, WebP, MP4 and metadata JSON are accepted')
    if (contentType === MEDIA_TYPES.json) checkMetadata(bytes)

    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const cid = await ipfsCid(bytes)
    const stored: StoredMedia = { cid, uri: `ipfs://${cid}`, sha256, size: bytes.length, contentType }
    await mkdir(this.dir, { recursive: true })
    const file = join(this.dir, cid)
    const exists = await stat(file).then(() => true, () => false)
    if (!exists) {
      if ((await this.usedBytes()) + bytes.length > this.maxStoreBytes) throw new MediaError(507, 'the media store is full')
      // write then rename, so a reader never sees half a file
      const tmp = join(this.dir, `.${randomUUID()}.tmp`)
      await writeFile(tmp, bytes)
      await writeFile(join(this.dir, `${cid}.json`), JSON.stringify(stored))
      await rename(tmp, file)
      this.used = (await this.usedBytes()) + bytes.length
      await writeFile(join(this.dir, 'usage.json'), JSON.stringify({ bytes: this.used }))
    }
    return stored
  }

  async get(cid: string): Promise<{ bytes: Uint8Array; meta: StoredMedia } | undefined> {
    const safe = parseCid(cid)
    if (!safe) return undefined
    try {
      const [bytes, meta] = await Promise.all([readFile(join(this.dir, safe)), readFile(join(this.dir, `${safe}.json`), 'utf8')])
      return { bytes, meta: JSON.parse(meta) as StoredMedia }
    } catch {
      return undefined
    }
  }
}
