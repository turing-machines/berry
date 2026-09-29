import {readFileSync} from 'node:fs'
import {Ajv2020} from 'ajv/dist/2020.js'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {immutable, encode, type Json} from '../../machine/memory/value.ts'
import {catalog, catalogId} from './catalog.ts'
import {lookup, pointer, update} from './data.ts'

const schema = (name: string) => JSON.parse(readFileSync(new URL(`./schema/${name}.json`,import.meta.url),'utf8'))
const ajv = new Ajv2020({strict:false,allErrors:false,validateFormats:true})
ajv.addFormat('date-time', fullFormats['date-time'])
ajv.addSchema(schema('common_types'))
ajv.addSchema(catalog as object,'https://a2ui.org/specification/v0_9/catalog.json')
const serverMessage = ajv.compile(schema('server_to_client'))
export const clientMessage = ajv.compile(schema('client_to_server'))
export type Component = Readonly<{id:string;component:string;[key:string]:Json}>
export type A2UISnapshot = Readonly<{surfaceId:string;sendDataModel:boolean;components:readonly Component[];data:Json}>
const maxBytes = 262144
const bound = (value: Json) => {if (new TextEncoder().encode(encode(value)).length > maxBytes) throw new Error('A2UI document exceeds 256 KiB')}
const object = (value: Json): value is Record<string,Json> => !!value && typeof value==='object' && !Array.isArray(value)

// This adapter owns protocol interpretation only. Berry owns publication,
// grants, action admission and exact revision identity independently of wire IDs.
export class A2UI {
  #surface: A2UISnapshot | undefined
  #messages = 0
  apply(input: Json): void {
    if (++this.#messages > 256) throw new Error('A2UI message allowance exceeded')
    const message = immutable(input); bound(message)
    if (!serverMessage(message)) throw new Error(`Invalid A2UI v0.9.1 message: ${ajv.errorsText(serverMessage.errors)}`)
    const envelope = message as Record<string,Json>
    const kind = Object.keys(envelope).find(key=>key!=='version')!, payload = envelope[kind] as Record<string,Json>
    const id = payload.surfaceId as string
    if (!id || id.length>128) throw new Error('Invalid A2UI surface identity')
    if (kind==='createSurface') {
      if (this.#surface) throw new Error('This document permits one active A2UI surface; delete it before creating another')
      if (payload.catalogId!==catalogId) throw new Error(`Unsupported A2UI catalog; supported: ${catalogId}`)
      this.#surface=immutable({surfaceId:id,sendDataModel:payload.sendDataModel===true,components:[],data:{}});return
    }
    if (!this.#surface || this.#surface.surfaceId!==id) throw new Error('A2UI message requires its created surface')
    if (kind==='deleteSurface') {this.#surface=undefined;return}
    let next = this.#surface
    if (kind==='updateComponents') {
      const incoming = payload.components as readonly Component[]
      if (new Set(incoming.map(item=>item.id)).size!==incoming.length) throw new Error('Duplicate component in A2UI update')
      const components = new Map(next.components.map(item=>[item.id,item]))
      for (const item of incoming) components.set(item.id,item)
      if (components.size>256) throw new Error('A2UI component allowance exceeded')
      next={...next,components:[...components.values()]}
    } else next={...next,data:update(next.data, payload.path as string | undefined ?? '/', payload.value)}
    bound(next); this.#surface=immutable(next)
  }
  snapshot(): A2UISnapshot {
    if (!this.#surface) throw new Error('A2UI document has no live surface')
    const snapshot=this.#surface, components=new Map(snapshot.components.map(item=>[item.id,item]))
    let visited=0
    const visit=(id:string,ancestors:readonly string[],inButton=false):void=>{
      if (++visited>1024 || ancestors.length>=32) throw new Error('A2UI rendered tree exceeds its bounds')
      if (ancestors.includes(id)) throw new Error('A2UI component cycle')
      const item=components.get(id)
      if (!item) throw new Error(`A2UI document has an unresolved component: ${id}`)
      if (inButton && item.component!=='Text') throw new Error('This catalog permits only Text inside Button')
      for (const value of Object.values(item)) if (object(value) && typeof value.path==='string') pointer(value.path)
      for (const field of ['text','label','value']) {
        const value=item[field]
        if (value===undefined) continue
        const resolved=object(value) && typeof value.path==='string' ? lookup(snapshot.data,value.path) : value
        if (resolved!==undefined && typeof resolved!==(item.component==='CheckBox' && field==='value' ? 'boolean' : 'string')) throw new Error(`A2UI ${item.id}.${field} has an incompatible data binding`)
      }
      const children=item.children as readonly string[] | undefined ?? (typeof item.child==='string' ? [item.child] : [])
      for (const child of children) visit(child,[...ancestors,id],inButton || item.component==='Button')
      if (item.component==='Button') {
        const event=(item.action as {event:{context?:Record<string,Json>}}).event
        for (const value of Object.values(event.context ?? {})) if (object(value) && typeof value.path==='string') pointer(value.path)
      }
    }
    visit('root',[])
    return snapshot
  }
}

export function parseA2UI(bytes: Uint8Array): A2UISnapshot {
  if (bytes.length>maxBytes) throw new Error('A2UI source exceeds 256 KiB')
  const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes), protocol=new A2UI()
  const lines=source.split(/\r?\n/).filter(line=>line.trim())
  if (!lines.length) throw new Error('Empty A2UI document')
  for (const line of lines) protocol.apply(JSON.parse(line))
  return protocol.snapshot()
}
