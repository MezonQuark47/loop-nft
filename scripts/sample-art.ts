// Writes a small demo collection to data/sample/: six generated pictures, a
// cover, and a mint sheet (CSV). The pictures are drawn here, pixel by pixel,
// from a fixed seed, so every run gives the same files and the same hashes.
//
// Usage (from the repo root):  node scripts/sample-art.ts

import { mkdir, writeFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'

const OUT = new URL('../data/sample/', import.meta.url)
const SIZE = 640

// ---------- a minimal PNG encoder (8-bit RGB, no interlace) ----------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])))
  return Buffer.concat([head, data, crc])
}

function png(width: number, height: number, rgb: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // truecolour
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0 // filter: none
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array()),
  ])
}

// ---------- drawing ----------

type RGB = [number, number, number]

function mulberry32(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

interface Palette {
  name: string
  sky: [string, string]
  orb: [string, string]
  glow: string
}

const PALETTES: Palette[] = [
  { name: 'Tidewater', sky: ['#05100e', '#0f2a25'], orb: ['#0b3b33', '#7df0c6'], glow: '#46d8a6' },
  { name: 'Ember', sky: ['#120806', '#2c130b'], orb: ['#3b1207', '#ffb27a'], glow: '#ff8a4c' },
  { name: 'Lilac Hour', sky: ['#0b0812', '#1f1630'], orb: ['#251a45', '#d7c2ff'], glow: '#a98bff' },
  { name: 'Brass', sky: ['#0d0b05', '#2a2410'], orb: ['#3a2f0c', '#ffe08a'], glow: '#e9b664' },
  { name: 'Glacier', sky: ['#050a12', '#0f1d33'], orb: ['#0d2547', '#bfe3ff'], glow: '#6fb7ff' },
  { name: 'Rosewood', sky: ['#120709', '#2e1117'], orb: ['#4a1220', '#ffb8c6'], glow: '#f07f9a' },
]

interface Scene {
  palette: Palette
  orb: { x: number; y: number; r: number }
  moons: Array<{ x: number; y: number; r: number }>
  ring: boolean
  seed: number
}

function scene(i: number): Scene {
  const rnd = mulberry32(1000 + i * 7919)
  const palette = PALETTES[i % PALETTES.length]
  const orb = { x: 0.38 + rnd() * 0.24, y: 0.4 + rnd() * 0.2, r: 0.2 + rnd() * 0.08 }
  const moons = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => {
    const a = rnd() * Math.PI * 2
    const d = orb.r * (1.55 + rnd() * 0.6)
    return { x: orb.x + Math.cos(a) * d, y: orb.y + Math.sin(a) * d, r: 0.018 + rnd() * 0.03 }
  })
  return { palette, orb, moons, ring: rnd() > 0.45, seed: i }
}

function render(s: Scene, size: number): Buffer {
  const out = Buffer.alloc(size * size * 3)
  const rnd = mulberry32(42 + s.seed)
  const [sky0, sky1] = s.palette.sky.map(hex)
  const [orbDark, orbLight] = s.palette.orb.map(hex)
  const glow = hex(s.palette.glow)
  const light = [-0.55, -0.6, 0.58]
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / size
      const y = (py + 0.5) / size
      // sky: vertical gradient, darkened at the edges
      let c = mix(sky0, sky1, y * 0.9)
      const vig = 1 - 0.55 * Math.pow(Math.hypot(x - 0.5, y - 0.5) * 1.35, 2.2)
      c = [c[0] * vig, c[1] * vig, c[2] * vig]
      // glow around the orb
      const dx = x - s.orb.x
      const dy = y - s.orb.y
      const d = Math.hypot(dx, dy)
      const halo = Math.exp(-Math.pow(Math.max(0, d - s.orb.r) / (s.orb.r * 0.55), 2)) * 0.45
      c = mix(c, glow, halo * 0.55)
      // the ring, behind and in front of the orb
      if (s.ring) {
        const ry = dy * 3.2
        const rd = Math.hypot(dx, ry)
        const band = smooth(s.orb.r * 1.45, s.orb.r * 1.5, rd) * (1 - smooth(s.orb.r * 1.68, s.orb.r * 1.74, rd))
        const front = dy > 0 || d > s.orb.r
        if (band > 0 && front) c = mix(c, mix(glow, orbLight, 0.4), band * 0.55)
      }
      // the orb: lit sphere with a soft terminator and a specular point
      if (d < s.orb.r + 0.004) {
        const nx = dx / s.orb.r
        const ny = dy / s.orb.r
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny))
        const lambert = Math.max(0, nx * light[0] + ny * light[1] + nz * light[2])
        const rim = Math.pow(1 - nz, 3) * 0.6
        let o = mix(orbDark, orbLight, Math.pow(lambert, 1.2))
        o = mix(o, glow, rim)
        const spec = Math.pow(Math.max(0, lambert), 40) * 0.9
        o = mix(o, [255, 255, 255], spec)
        const edge = 1 - smooth(s.orb.r - 0.004, s.orb.r + 0.004, d)
        c = mix(c, o, edge)
      }
      // moons
      for (const m of s.moons) {
        const md = Math.hypot(x - m.x, y - m.y)
        if (md < m.r + 0.003) {
          const shade = 0.35 + 0.65 * Math.max(0, 1 - (x - m.x + m.r * 0.4) / (m.r * 2) - (y - m.y + m.r * 0.4) / (m.r * 2))
          c = mix(c, mix(orbDark, orbLight, shade), 1 - smooth(m.r - 0.003, m.r + 0.003, md))
        }
      }
      // stars, only in open sky
      const inBody = d < s.orb.r + 0.01 || s.moons.some((m) => Math.hypot(x - m.x, y - m.y) < m.r + 0.006)
      const star = rnd() > 0.9993
      if (star && !inBody) c = mix(c, [230, 240, 236], 0.5 + rnd() * 0.5)
      // grain
      const g = (rnd() - 0.5) * 9
      const o = (py * size + px) * 3
      out[o] = clamp(c[0] + g)
      out[o + 1] = clamp(c[1] + g)
      out[o + 2] = clamp(c[2] + g)
    }
  }
  return png(size, size, out)
}

async function main() {
  await mkdir(OUT, { recursive: true })
  const rows = [['file_name', 'name', 'description', 'Palette', 'Moons', 'Ring']]
  for (let i = 0; i < 6; i++) {
    const s = scene(i)
    const file = `orb-${String(i + 1).padStart(2, '0')}.png`
    await writeFile(new URL(file, OUT), render(s, SIZE))
    rows.push([file, `Night Orb ${i + 1}`, `A ${s.palette.name.toLowerCase()} orb with ${s.moons.length} moon${s.moons.length === 1 ? '' : 's'}.`, s.palette.name, String(s.moons.length), s.ring ? 'yes' : 'no'])
    console.log(`wrote ${file}`)
  }
  // the cover: a wider orb in the first palette
  await writeFile(new URL('cover.png', OUT), render({ ...scene(0), orb: { x: 0.5, y: 0.52, r: 0.26 }, ring: true, seed: 99 }, SIZE))
  console.log('wrote cover.png')
  const csv = rows.map((r) => r.map((f) => (/[",\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f)).join(',')).join('\n') + '\n'
  await writeFile(new URL('sheet.csv', OUT), csv)
  console.log('wrote sheet.csv')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
