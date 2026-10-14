import {utf8Length} from '../../utils/utf8.ts'
import {readFileSync} from 'node:fs'
import {Ajv2020} from 'ajv/dist/2020.js'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {immutable, encode, type Json} from '../../machine/memory/value.ts'
import {catalog, catalogId} from './catalog.ts'
import {lookup, pointer, update} from './data.ts'

const schema = (name: string) => JSON.parse(readFileSync(new URL(`./schema/${name}.json`,import.meta.url),'utf8'))
const serverSchema = schema('server_to_client')
function validator(catalog:Json){
  const ajv = new Ajv2020({strict:false,allErrors:false,validateFormats:true})
  ajv.addFormat('date-time', fullFormats['date-time'])
  ajv.addSchema(schema('common_types'))
  ajv.addSchema(catalog as object,'https://a2ui.org/specification/v0_9/catalog.json')
  return {ajv,message:ajv.compile(serverSchema)}
}
export type Component = Readonly<{id:string;component:string;[key:string]:Json}>
export type A2UISnapshot = Readonly<{catalogId:string;surfaceId:string;sendDataModel:boolean;components:readonly Component[];data:Json}>
export type A2UICatalog = Readonly<{id:string;schema:Json;validate(snapshot:A2UISnapshot):void}>
export const formsCatalog:A2UICatalog={id:catalogId,schema:catalog,validate:validateForms}
// A registered catalog is immutable; every parsed document reuses its compiled validators.
const validators=new WeakMap<A2UICatalog,ReturnType<typeof validator>>()
const compiled=(catalog:A2UICatalog)=>{
  let held=validators.get(catalog)
  if(!held)validators.set(catalog,held=validator(catalog.schema))
  return held
}
// Client-to-server conformance is checked on demand, never while loading the host.
let client: ReturnType<ReturnType<typeof validator>['ajv']['compile']> | undefined
export const clientMessage = () => client ??= compiled(formsCatalog).ajv.compile(schema('client_to_server'))
const maxBytes = 262144
const bound = (value: Json) => {if (utf8Length(encode(value)) > maxBytes) throw new Error('A2UI document exceeds 256 KiB')}
const object = (value: Json): value is Record<string,Json> => !!value && typeof value==='object' && !Array.isArray(value)

// This adapter owns protocol interpretation only. Berry owns publication,
// grants, action admission and exact revision identity independently of wire IDs.
export class A2UI {
  #surface: A2UISnapshot | undefined
  #messages = 0
  readonly #catalogs:ReadonlyMap<string,A2UICatalog & ReturnType<typeof validator>>
  constructor(catalogs:readonly A2UICatalog[]=[formsCatalog]){
    if(!catalogs.length || new Set(catalogs.map(item=>item.id)).size!==catalogs.length)throw Error('Invalid A2UI catalog registration')
    this.#catalogs=new Map(catalogs.map(item=>[item.id,{...item,...compiled(item)}]))
  }
  apply(input: Json): void {
    if (++this.#messages > 256) throw new Error('A2UI message allowance exceeded')
    const message = immutable(input); bound(message)
    if (!object(message) || message.version !== 'v0.9.1')
      throw new Error('Each A2UI protocol message requires version:"v0.9.1" and its operation in the same object; a separate version header is not supported')
    const envelope = message as Record<string,Json>
    const creating=envelope?.createSurface
    if (!this.#surface && !object(creating ?? null))
      throw new Error('The first A2UI message must create its surface: {"version":"v0.9.1","createSurface":{"surfaceId":"form","catalogId":"' + [...this.#catalogs.keys()][0] + '"}}. Follow it with updateComponents and updateDataModel messages using the same surfaceId. componentUpdate, dataModelUpdate and beginRendering are not this protocol.')
    const requested=object(creating ?? null) ? (creating as Record<string,Json>).catalogId : this.#surface?.catalogId
    const selected=typeof requested==='string' ? this.#catalogs.get(requested) : undefined
    if(!selected)throw Error('Unsupported A2UI catalog; supported: '+[...this.#catalogs.keys()].join(', '))
    if (!selected.message(message)) {
      // oneOf errors otherwise hide the actual offending field among failures
      // for operations that were never requested. Keep the official schema as
      // authority and report its field names; never repair the proposed input.
      const operation=Object.keys(envelope).find(key=>key!=='version')
      const errors=selected.message.errors ?? []
      const relevant=operation ? errors.filter(error=>error.instancePath===`/${operation}` || error.instancePath.startsWith(`/${operation}/`)) : []
      const details=(relevant.length ? relevant : errors).slice(0,6)
        .map(error=>`${error.instancePath || '/'} ${error.message}: ${JSON.stringify(error.params)}`).join('; ')
      const definition=Object.values(serverSchema.$defs as Record<string,{properties?:Record<string,{properties?:object}>}>)
        .find(value=>operation && Object.hasOwn(value.properties ?? {},operation))?.properties?.[operation!]
      const fields=definition?.properties ? ` Allowed ${operation} payload keys: ${Object.keys(definition.properties).join(', ')}.` : ''
      throw new Error(`Invalid A2UI v0.9.1 message: ${details.slice(0,3000)}.${fields}`)
    }
    const kind = Object.keys(envelope).find(key=>key!=='version')!, payload = envelope[kind] as Record<string,Json>
    const id = payload.surfaceId as string
    if (!id || id.length>128) throw new Error('Invalid A2UI surface identity')
    if (kind==='createSurface') {
      if (this.#surface) throw new Error('This document permits one active A2UI surface; delete it before creating another')
      this.#surface=immutable({catalogId:selected.id,surfaceId:id,sendDataModel:payload.sendDataModel===true,components:[],data:{}});return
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
    this.#catalogs.get(this.#surface.catalogId)!.validate(this.#surface)
    return this.#surface
  }
}

export function validateForms(snapshot:A2UISnapshot):void {
    const components=new Map(snapshot.components.map(item=>[item.id,item]))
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
        if (item.component==='ChoicePicker' && field==='value') {
          const options=item.options as {value:string}[], ids=options.map(option=>option.value)
          if (new Set(ids).size!==ids.length || resolved!==undefined && (!Array.isArray(resolved)
            || resolved.some(id=>typeof id!=='string' || !ids.includes(id)) || new Set(resolved).size!==resolved.length
            || item.variant==='mutuallyExclusive' && resolved.length>1)) throw new Error('A2UI choice binding is invalid')
          continue
        }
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
}

export function parseA2UI(bytes: Uint8Array,catalogs?:readonly A2UICatalog[]): A2UISnapshot {
  if (bytes.length>maxBytes) throw new Error('A2UI source exceeds 256 KiB')
  const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes), protocol=new A2UI(catalogs)
  const lines=source.split(/\r?\n/).filter(line=>line.trim())
  if (!lines.length) throw new Error('Empty A2UI document')
  for (const line of lines) protocol.apply(JSON.parse(line))
  return protocol.snapshot()
}
