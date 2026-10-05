import type { ContentResourceData } from '../machine/content-resources.ts'
import { MediaType } from '../utils/media-type.ts'

export function htmlFiles(resources: readonly ContentResourceData[], index: string) {
  const entry = resources.find(resource => resource.uri === index)
  if (!entry || new MediaType(entry.mimeType).essence !== 'text/html') throw new Error('Site index must be a packaged HTML resource')
  if (new URL(index).search || new URL(index).hash) throw new Error('HTML index must not contain a query or fragment')
  const base = new URL('.', index)
  const files = resources.flatMap(resource => {
    const url = new URL(resource.uri)
    if (url.protocol !== base.protocol || url.host !== base.host || !url.pathname.startsWith(base.pathname) || url.search || url.hash) return []
    const path = '/' + decodeURIComponent(url.pathname.slice(base.pathname.length))
    if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '.' || part === '..') || path.startsWith('/api/')) throw new Error('Invalid or reserved site resource path')
    return [{path, mimeType: resource.mimeType, bytes: Buffer.from(resource.blob, 'base64')}]
  })
  if (new Set(files.map(file => file.path)).size !== files.length) throw new Error('Ambiguous decoded HTML resource paths')
  return {files, index: '/' + decodeURIComponent(new URL(index).pathname.slice(base.pathname.length))}
}
