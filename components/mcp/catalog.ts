import type {MCPCatalog} from './resource.ts'
import {address, type Json} from '../../machine/memory/value.ts'

export type CatalogQuery = Readonly<{action: string; catalog?: string; tool?: string; text?: string; after?: string; limit?: number}>

// Project one original discovery. The token still pins the complete catalog;
// pages and individual schemas do not become another inventory or grant store.
export function catalogView(catalog: MCPCatalog, query: CatalogQuery): Json {
  const original = catalog.public, permitted = new Set(original.permitted as string[])
  const identity = {server: original.server!, connection: original.connection!, catalog: original.catalog}
  if (query.action === 'describe') {
    if (query.catalog !== original.catalog) throw new Error('MCP catalog changed or was not selected; list again before describing a Tool')
    const tool = catalog.tools.find(tool => tool.name === query.tool)
    if (!tool) throw new Error('Select an exact Tool name from the current MCP catalog')
    return {...identity, tool: tool as Json, permitted: permitted.has(tool.name)}
  }
  if (query.after !== undefined && query.catalog !== original.catalog) throw new Error('MCP catalog page is stale; start discovery again')
  if (query.text !== undefined && Buffer.byteLength(query.text) > 256) throw new Error('MCP catalog search is limited to 256 bytes')
  const text = query.text?.trim().toLowerCase(), limit = query.limit ?? 16
  const selected = catalog.tools.filter(tool => !text || [tool.name, tool.title ?? '', tool.description ?? ''].some(value => value.toLowerCase().includes(text)))
  const fingerprint = address({text: query.text ?? null})
  let offset = 0
  if (query.after !== undefined) {
    try {
      if (query.after.length > 1024) throw new Error('Oversized cursor')
      const cursor = JSON.parse(Buffer.from(query.after, 'base64url').toString())
      if (cursor.catalog !== original.catalog || cursor.query !== fingerprint || !Number.isSafeInteger(cursor.offset)
        || cursor.offset < 0 || cursor.offset > selected.length) throw new Error('Changed query')
      offset = cursor.offset
    } catch {throw new Error('MCP catalog cursor does not belong to this query; start discovery again')}
  }
  const page = selected.slice(offset, offset + limit)
  const result = {...identity, total: selected.length, tools: page.map(tool => ({name: tool.name,
    ...(tool.title ? {title: tool.title.slice(0, 256)} : {}), description: (tool.description ?? '').slice(0, 512),
    descriptionTruncated: (tool.description?.length ?? 0) > 512, permitted: permitted.has(tool.name)})),
    next: offset + page.length < selected.length ? Buffer.from(JSON.stringify({catalog: original.catalog, query: fingerprint, offset: offset + page.length})).toString('base64url') : null}
  if (Buffer.byteLength(JSON.stringify(result)) > 65536) throw new Error('MCP catalog page exceeds 64 KiB; use a smaller limit or a narrower search')
  return result
}
