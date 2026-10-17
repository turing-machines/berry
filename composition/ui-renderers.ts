import {appDocument} from '../adapters/mcp-app/document.ts'
import {sandboxHTML} from '../adapters/mcp-app/sandbox.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {a2uiSnapshotHTML} from '../adapters/a2ui/html.ts'
import {parseA2UI,formsCatalog,type A2UICatalog,type A2UISnapshot} from '../adapters/a2ui/protocol.ts'
import {MediaType} from '../utils/media-type.ts'
import {htmlFiles} from '../server/files.ts'
import type {ContentResourceData} from '../machine/content-resources.ts'
import type {UICatalog} from './ui-catalogs.ts'
import {catalog, catalogId} from '../adapters/a2ui/catalog.ts'
import {catalog as jsonCatalog, type JsonRenderCatalog} from '../adapters/json-render/catalog.ts'
import {jsonRenderFiles,jsonRenderPreviewFiles} from '../adapters/json-render/html.ts'
import {isMediaPart,readContent,type Content,type Part} from '../machine/ports/content.ts'
import {isObject} from '../utils/object.ts'
import {readInlineSpec,inlineDocument} from '../adapters/json-render/stream.ts'

// Host-installed rendering code consumes packaged bytes. It cannot select an
// agent, grant an action or acknowledge work. UI publication owns those.
// Additional formats pin their renderer contract version in retained content.
type RenderedUI = ReturnType<typeof htmlFiles> & {policy?: 'embedded' | 'mcp-sandbox'; initial?: Json; actions?: readonly string[]}
export interface UIRenderer {
  readonly format: string
  readonly version: string
  readonly catalogs?: readonly UICatalog[]
  // Structured authoring uses the same packaged validator and retained bytes.
  readonly document?: Readonly<{mimeType: string; encode(value: Json): string}>
  readonly response?: Readonly<{
    read(text:string,complete:boolean):{before:string;after:string;document?:Json;preview?:Json;title?:string;actions?:readonly string[]} | undefined
    preview():ReturnType<typeof htmlFiles>
  }>
  readonly content?: (resources: readonly ContentResourceData[], index: string) => Content | undefined
  readonly snapshot?: (resources: readonly ContentResourceData[], index: string) => Json
  prepare(resources: readonly ContentResourceData[], index: string): RenderedUI | Promise<RenderedUI>
}

export const htmlRenderer: UIRenderer = {format:'html',version:'html-v1',prepare:htmlFiles,
  document:{mimeType:'text/html; charset=utf-8',encode(value){
    if(typeof value!=='string')throw new Error('HTML document must be a string')
    return value
  }}}

export function createJsonRenderer(selected:JsonRenderCatalog):UIRenderer {
  const {descriptor,documentSchema,instructions}=selected
  return {
  format:'json-render',version:descriptor.version,
  document:{mimeType:'application/json',encode:JSON.stringify},
  catalogs:[{id:descriptor.id,version:descriptor.version,title:descriptor.title,instructions,schema:documentSchema,components:descriptor.components}],
  snapshot(resources,index) {
    const entry=resources.find(resource=>resource.uri===index)
    if (!entry) throw new Error('Retained document is unavailable')
    return selected.readDocument(Buffer.from(entry.blob,'base64')).spec as Json
  },
  content(resources,index) {
    const entry=resources.find(resource=>resource.uri===index)
    if(!entry)throw Error('Retained document is unavailable')
    const {spec,actions}=selected.readDocument(Buffer.from(entry.blob,'base64'))
    if(actions.length || Object.keys(spec.state ?? {}).length)return
    const parts:Part[]=[]
    const visit=(id:string):boolean=>{
      const element=spec.elements[id]!
      if(element.on || element.visible!==undefined)return false
      const reference=element.props.reference
      if(element.type==='ReferenceChip' && !element.children?.length && isObject(reference) && reference.kind==='file'){
        const content=readContent({parts:[reference.part!]})
        if(!content || !content.parts.every(isMediaPart))return false
        parts.push(...content.parts);return true
      }
      // Only inert file-only documents project as attachments. Authored state,
      // controls and mixed layouts keep their captured renderer and semantics.
      return ['Stack','Grid'].includes(element.type) && !!element.children?.length && element.children.every(visit)
    }
    return visit(spec.root) && parts.length ? {parts} : undefined
  },
  response:{preview:()=>jsonRenderPreviewFiles(selected),read(text,complete){
    const parsed=readInlineSpec(text,complete,selected)
    if(!parsed)return undefined
    const title=parsed.spec?.elements[parsed.spec.root]?.props.title
    return {before:parsed.before,after:parsed.after,...(parsed.spec?{document:inlineDocument(parsed.spec,selected),preview:parsed.spec as Json}:{}),
      ...(typeof title==='string' && title?{title}:{}),...(parsed.actions?{actions:parsed.actions}:{})}
  }},
  prepare(resources,index){
    const entry=resources.find(resource=>resource.uri===index)
    if(!entry || new MediaType(entry.mimeType).essence!=='application/json')throw Error('JSON-render index must be a packaged JSON resource')
    return jsonRenderFiles(Buffer.from(entry.blob,'base64'),selected)
  },
}

}
export const jsonRenderer=createJsonRenderer(jsonCatalog)

export type InstalledA2UICatalog = UICatalog & A2UICatalog & Readonly<{render(snapshot:A2UISnapshot):string}>
export const berryForms:InstalledA2UICatalog={...formsCatalog,id:catalogId,version:'a2ui-0.9.1-berry-forms-1',title:'Berry A2UI forms',
    instructions:`Use the installed Berry forms profile of A2UI v0.9.1. Catalog ID: ${catalogId}. Select component names and props from the schemas supplied with this catalog; the upstream Basic Catalog has a different contract.\nFor machine.ui.publish, supply document as an array of complete protocol messages; packaged resources encode those messages as JSONL. Keep one active surface with root component ID root, define every static child and initialize referenced data paths.\nButtons name explicitly bound actions. Their input carries the A2UI action message and resolved context; a local field edit or a visible button does not persist domain data. Read the action result before reporting a saved effect. Use only the supported static tree, data paths and action profile; arbitrary functions and remote catalogs are not admitted.`,
    schema:catalog,components:(catalog as {components:Record<string,Json>}).components,render:a2uiSnapshotHTML}

export function createA2UIRenderer(catalogs:readonly InstalledA2UICatalog[]):UIRenderer {
  if(!catalogs.length || new Set(catalogs.map(item=>item.id)).size!==catalogs.length)throw Error('Invalid A2UI catalog registration')
  const installed=catalogs.map(item=>Object.freeze({...item}))
  return {
  format:'a2ui', version:address(installed.map(({id,version,schema})=>({id,version,schema}))),
  catalogs:installed,
  document:{mimeType:'application/jsonl',encode(value){
    if(!Array.isArray(value))throw new Error('A2UI document requires an array of protocol messages')
    return value.map(item=>JSON.stringify(item)).join('\n')
  }},
  prepare(resources,index) {
    const entry=resources.find(resource=>resource.uri===index)
    if (!entry || !['application/jsonl','application/x-ndjson'].includes(new MediaType(entry.mimeType).essence)) {
      throw new Error('A2UI index must be a packaged JSONL resource')
    }
    const snapshot=parseA2UI(Buffer.from(entry.blob,'base64'),installed)
    const selected=installed.find(item=>item.id===snapshot.catalogId)!
    return {index:'/index.html',files:[{path:'/index.html',mimeType:'text/html',bytes:Buffer.from(selected.render(snapshot))}]}
  },
  }
}
export const a2uiRenderer: UIRenderer = {...createA2UIRenderer([berryForms]),version:berryForms.version}


export const mcpAppRenderer: UIRenderer = {
  format:'mcp-app', version:'mcp-app-2026-01-26-v2',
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
    const packaged=htmlFiles(resources,index),proxy='/__berry_mcp_sandbox.html'
    if(packaged.files.some(file=>file.path===proxy))throw Error('Reserved MCP App sandbox path')
    const html=Buffer.from(entry.blob,'base64').toString('utf8')
    if(Buffer.byteLength(html)>49152)throw Error('MCP App HTML exceeds the sandbox message allowance')
    return {files:[...packaged.files,{path:proxy,mimeType:'text/html',bytes:Buffer.from(sandboxHTML)}],index:proxy,policy:'mcp-sandbox',
      initial:{...(initial as Record<string,Json>|undefined),html}}
  },
}
