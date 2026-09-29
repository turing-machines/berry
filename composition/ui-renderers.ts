import {appDocument} from '../adapters/mcp-app/document.ts'
import type {Json} from '../machine/memory/value.ts'
import {a2uiHTML} from '../adapters/a2ui/html.ts'
import {MediaType} from '../utils/media-type.ts'
import {htmlFiles} from '../routines/html.ts'
import type {ResourceContent} from '../routines/resources.ts'

// Host-installed rendering code consumes packaged bytes. It cannot select an
// agent, grant an action or acknowledge work. Native publication owns those.
// Additional formats pin their renderer contract version in retained content.
type RenderedUI = ReturnType<typeof htmlFiles> & {policy?: 'embedded'; initial?: Json}
export interface UIRenderer {
  readonly format: string
  readonly version: string
  prepare(resources: readonly ResourceContent[], index: string): RenderedUI | Promise<RenderedUI>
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


export const mcpAppRenderer: UIRenderer = {
  format:'mcp-app', version:'mcp-app-2026-01-26-v1',
  prepare(resources,index) {
    let initial:Json|undefined
    const document=resources.find(resource=>resource.uri===index)
    if (document && new MediaType(document.mimeType).essence==='application/json') {
      const parsed=appDocument(Buffer.from(document.blob,'base64'))
      index=parsed.resourceUri;initial=parsed.initial
    }
    const entry=resources.find(resource=>resource.uri===index)
    if (!entry || new URL(index).protocol!=='ui:' || new MediaType(entry.mimeType).parameters.profile!=='mcp-app') {
      throw new Error('MCP App index requires a packaged ui:// resource with text/html;profile=mcp-app')
    }
    return {...htmlFiles(resources,index),policy:'embedded',...(initial===undefined?{}:{initial})}
  },
}
