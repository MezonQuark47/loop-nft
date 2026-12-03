// A small RFC 4180 reader for mint sheets: quoted fields, doubled quotes,
// commas and line breaks inside quotes, CRLF or LF.

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const src = text.replace(/^﻿/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''))
}

export interface SheetRow {
  fileName: string
  name?: string
  description?: string
  attributes: Array<{ trait_type: string; value: string }>
}

/**
 * Rows keyed by file name. Columns: file_name (required), name, description;
 * every other column becomes an attribute named after its header.
 */
export function readMintSheet(text: string): Map<string, SheetRow> {
  const [header, ...body] = parseCsv(text)
  if (!header) throw new Error('the sheet is empty')
  const cols = header.map((h) => h.trim())
  const fileCol = cols.findIndex((h) => h.toLowerCase() === 'file_name')
  if (fileCol < 0) throw new Error('the sheet needs a file_name column')
  const nameCol = cols.findIndex((h) => h.toLowerCase() === 'name')
  const descCol = cols.findIndex((h) => h.toLowerCase() === 'description')
  const out = new Map<string, SheetRow>()
  for (const r of body) {
    const fileName = (r[fileCol] ?? '').trim()
    if (!fileName) continue
    const attributes = cols
      .map((trait_type, i) => ({ trait_type, value: (r[i] ?? '').trim() }))
      .filter((a, i) => i !== fileCol && i !== nameCol && i !== descCol && a.trait_type && a.value)
    out.set(fileName, {
      fileName,
      name: nameCol >= 0 ? r[nameCol]?.trim() || undefined : undefined,
      description: descCol >= 0 ? r[descCol]?.trim() || undefined : undefined,
      attributes,
    })
  }
  return out
}
