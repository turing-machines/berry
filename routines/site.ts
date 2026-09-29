import { readComposition } from './build.ts'
import { readResources } from './resources.ts'
import type { Json } from '../machine/memory/value.ts'
import { MediaType } from '../utils/media-type.ts'

// HTTP interprets the retained files, not the routine format. A composition may
// contain only resources; no synthetic callable is needed for a static site.
export function siteFiles(read: (ref: string) => Json, root: string, index: string) {
  const composition = readComposition(read, root)
  const resources = readResources(read, composition.definition.resources ?? [])
  const entry = resources.find(resource => resource.uri === index)
  if (!entry || new MediaType(entry.mimeType).essence !== 'text/html') throw new Error('Site index must be a packaged HTML resource')
  const base = new URL('.', index)
  const files = resources.flatMap(resource => {
    const url = new URL(resource.uri)
    if (url.protocol !== base.protocol || url.host !== base.host || !url.pathname.startsWith(base.pathname) || url.search || url.hash) return []
    const path = '/' + decodeURIComponent(url.pathname.slice(base.pathname.length))
    if (path.split('/').some(part => part === '.' || part === '..') || path.startsWith('/api/')) throw new Error('Invalid or reserved site resource path')
    return [{path, mimeType: resource.mimeType, bytes: Buffer.from(resource.blob, 'base64')}]
  })
  return {files, index: '/' + decodeURIComponent(new URL(index).pathname.slice(base.pathname.length))}
}
