import { readComposition } from './build.ts'
import { readResources } from './resources.ts'
import type { Json } from '../machine/memory/value.ts'
import { htmlFiles } from './html.ts'

// HTTP interprets the retained files, not the routine format. A composition may
// contain only resources; no synthetic callable is needed for a static site.
export function siteFiles(read: (ref: string) => Json, root: string, index: string) {
  const composition = readComposition(read, root)
  const resources = readResources(read, composition.definition.resources ?? [])
  return htmlFiles(resources, index)
}
