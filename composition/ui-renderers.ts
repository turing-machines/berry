import {a2uiHTML} from '../adapters/a2ui/html.ts'
import {MediaType} from '../utils/media-type.ts'
import {htmlFiles} from '../routines/html.ts'
import type {ResourceContent} from '../routines/resources.ts'

// Host-installed rendering code consumes packaged bytes. It cannot select an
// agent, grant an action or acknowledge work. Native publication owns those.
// Additional formats pin their renderer contract version in retained content.
export interface UIRenderer {
  readonly format: string
  readonly version: string
  prepare(resources: readonly ResourceContent[], index: string): ReturnType<typeof htmlFiles> | Promise<ReturnType<typeof htmlFiles>>
}

export const htmlRenderer: UIRenderer = {format:'html',version:'html-v1',prepare:htmlFiles}

export const a2uiRenderer: UIRenderer = {
  format:'a2ui', version:'a2ui-0.9.1-berry-forms-1',
  prepare(resources,index) {
    const entry=resources.find(resource=>resource.uri===index)
    if (!entry || !['application/jsonl','application/x-ndjson'].includes(new MediaType(entry.mimeType).essence)) {
      throw new Error('A2UI index must be a packaged JSONL resource')
    }
    return {index:'/index.html',files:[{path:'/index.html',mimeType:'text/html',bytes:Buffer.from(a2uiHTML(Buffer.from(entry.blob,'base64')))}]}
  },
}
