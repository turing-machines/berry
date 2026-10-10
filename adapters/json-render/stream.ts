import {parseSpecStreamLine,applySpecStreamPatch} from './dist/stream.js'
import {catalog as installedCatalog,type JsonRenderCatalog,type CatalogSpec} from './catalog.ts'
import type {Json} from '../../machine/memory/value.ts'

export type InlineSpec = {before:string;after:string;closed:boolean;spec?:CatalogSpec;actions?:string[]}

// Explicit upstream inline fences only. Ordinary JSON and quoted code examples
// remain text. Bad operations never disappear into a partially accepted form.
export function readInlineSpec(text:string,complete:boolean,catalog:JsonRenderCatalog=installedCatalog):InlineSpec|undefined {
  const {descriptor,readDocument}=catalog
  if(Buffer.byteLength(text)>524288)throw Error('Inline UI response exceeds 512 KiB')
  const lines=text.split('\n')
  let start=-1,end=-1,fence=''
  for(let i=0;i<lines.length;i++){
    const line=lines[i]!.trimEnd()
    if(start>=0){if(line==='```'){end=i;break}continue}
    if(fence){if(line===fence)fence='';continue}
    if(line==='```spec'){start=i;continue}
    const opening=/^(`{3,}|~{3,})/.exec(line)
    if(opening)fence=opening[1]!
  }
  if(start<0)return undefined
  if(complete && end<0)throw Error('Inline UI spec is incomplete')
  if(end>=0 && lines.slice(end+1).some(line=>line==='```spec'))throw Error('One inline spec per response is supported')
  const value:Record<string,unknown>={}
  let admitted:ReturnType<typeof readDocument>|undefined,preview:typeof admitted,count=0
  let invalid:unknown
  const safe=(value:unknown,depth=0):void=>{
    if(depth>32)throw Error('Inline UI nesting exceeds 32')
    if(value && typeof value==='object')for(const [key,child] of Object.entries(value)){
      if(['__proto__','prototype','constructor'].includes(key))throw Error('Unsafe inline UI object key')
      safe(child,depth+1)
    }
  }
  for(const line of lines.slice(start+1,end<0 ? -1 : end)){
    if(!line.trim())continue
    if(++count>1024)throw Error('Inline UI patch allowance exceeded')
    const patch=parseSpecStreamLine(line)
    if(!patch || !['add','replace','remove'].includes(patch.op))throw Error('Invalid or unsupported inline UI patch')
    if(!/^\/(root|elements|state)(\/|$)/.test(patch.path) || patch.path.length>512
      || patch.path.split('/').length>32 || patch.path.split('/').some(part=>/^\d+$/.test(part) && Number(part)>4096)
      || /~(?![01])/.test(patch.path) || patch.path.split('/').some(part=>['__proto__','prototype','constructor'].includes(part.replaceAll('~1','/').replaceAll('~0','~'))))throw Error('Unsafe inline UI patch path')
    safe(patch.value)
    applySpecStreamPatch(value,patch)
    if(JSON.stringify(value).length>262144)throw Error('Inline UI spec exceeds 256 KiB')
    try{admitted=readDocument(Buffer.from(JSON.stringify({catalogId:descriptor.id,catalogVersion:descriptor.version,spec:value})));preview=admitted;invalid=undefined}catch(error){admitted=undefined;invalid=error}
  }
  if(complete && !admitted)throw invalid ?? Error('Inline UI does not form a valid installed catalog document')
  if(!complete)admitted=preview
  return {before:lines.slice(0,start).join('\n').trimEnd(),after:end<0?'':lines.slice(end+1).join('\n').trimStart(),closed:end>=0,
    ...(admitted ? {spec:admitted.spec,actions:admitted.actions} : {})}
}

export function inlineDocument(spec:CatalogSpec,catalog:JsonRenderCatalog=installedCatalog):Json {
  const {descriptor}=catalog
  return {catalogId:descriptor.id,catalogVersion:descriptor.version,spec} as Json
}
