import {Ajv2020} from 'ajv/dist/2020.js'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {capture, captureWithSize, type Value} from '../../runtime/memory/value.ts'
import {catalog} from './catalog.ts'
import {catalogId, validateForms, type Component, type A2UISnapshot} from './forms.ts'
import commonSchema from './schema/common_types.json' with {type: 'json'}
import serverSchema from './schema/server_to_client.json' with {type: 'json'}
import clientSchema from './schema/client_to_server.json' with {type: 'json'}
import {update} from './data.ts'

function validator(catalog:Value){
  const ajv = new Ajv2020({strict:false,allErrors:false,validateFormats:true})
  ajv.addFormat('date-time', fullFormats['date-time'])
  ajv.addSchema(commonSchema)
  ajv.addSchema(catalog as object,'https://a2ui.org/specification/v0_9/catalog.json')
  return {ajv,message:ajv.compile(serverSchema)}
}
export type A2UICatalog = Readonly<{id:string;schema:Value;validate(snapshot:A2UISnapshot):void}>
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
export const clientMessage = () => client ??= compiled(formsCatalog).ajv.compile(clientSchema)
const maxBytes = 262144
const object = (value: Value): value is Record<string,Value> => !!value && typeof value==='object' && !Array.isArray(value)

// This adapter owns protocol interpretation only. Berry owns publication,
// grants, action admission and exact revision identity independently of wire IDs.
export class A2UI {
  #surface: A2UISnapshot | undefined
  #bytes = 0
  #messages = 0
  readonly #catalogs:ReadonlyMap<string,A2UICatalog & ReturnType<typeof validator>>
  constructor(catalogs:readonly A2UICatalog[]=[formsCatalog]){
    if(!catalogs.length || new Set(catalogs.map(item=>item.id)).size!==catalogs.length)throw Error('Invalid A2UI catalog registration')
    this.#catalogs=new Map(catalogs.map(item=>[item.id,{...item,...compiled(item)}]))
  }
  apply(input: Value): void {
    if (++this.#messages > 256) throw new Error('A2UI message allowance exceeded')
    if (this.#bytes >= maxBytes) throw new Error('A2UI document exceeds 256 KiB')
    const {value: message, bytes} = captureWithSize(input, maxBytes - this.#bytes)
    this.#bytes += bytes
    if (!object(message) || message.version !== 'v0.9.1')
      throw new Error('Each A2UI protocol message requires version:"v0.9.1" and its operation in the same object; a separate version header is not supported')
    const envelope = message as Record<string,Value>
    const creating=envelope?.createSurface
    if (!this.#surface && !object(creating ?? null))
      throw new Error('The first A2UI message must create its surface: {"version":"v0.9.1","createSurface":{"surfaceId":"form","catalogId":"' + [...this.#catalogs.keys()][0] + '"}}. Follow it with updateComponents and updateDataModel messages using the same surfaceId. componentUpdate, dataModelUpdate and beginRendering are not this protocol.')
    const requested=object(creating ?? null) ? (creating as Record<string,Value>).catalogId : this.#surface?.catalogId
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
    const kind = Object.keys(envelope).find(key=>key!=='version')!, payload = envelope[kind] as Record<string,Value>
    const id = payload.surfaceId as string
    if (!id || id.length>128) throw new Error('Invalid A2UI surface identity')
    let next = this.#surface
    if (kind==='createSurface') {
      if (next) throw new Error('This document permits one active A2UI surface; delete it before creating another')
      next={catalogId:selected.id,surfaceId:id,sendDataModel:payload.sendDataModel===true,components:[],data:{}}
    } else if (!next || next.surfaceId!==id) throw new Error('A2UI message requires its created surface')
    else if (kind==='deleteSurface') {this.#surface=undefined;return}
    else if (kind==='updateComponents') {
      const incoming = payload.components as readonly Component[]
      if (new Set(incoming.map(item=>item.id)).size!==incoming.length) throw new Error('Duplicate component in A2UI update')
      const components = new Map(next.components.map(item=>[item.id,item]))
      for (const item of incoming) components.set(item.id,item)
      if (components.size>256) throw new Error('A2UI component allowance exceeded')
      next={...next,components:[...components.values()]}
    } else next={...next,data:update(next.data, payload.path as string | undefined ?? '/', payload.value)}
    this.#surface=capture(next, maxBytes) as A2UISnapshot
  }
  snapshot(): A2UISnapshot {
    const surface = this.#surface
    if (!surface) throw new Error('A2UI document has no live surface')
    this.#catalogs.get(surface.catalogId)!.validate(surface)
    return surface
  }
}

export function parseA2UI(bytes: Uint8Array,catalogs?:readonly A2UICatalog[]): A2UISnapshot {
  if (bytes.length>maxBytes) throw new Error('A2UI source exceeds 256 KiB')
  const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes), protocol=new A2UI(catalogs)
  const lines=source.split(/\r?\n/).filter(line=>line.trim())
  if (!lines.length) throw new Error('Empty A2UI document')
  for (const line of lines) protocol.apply(JSON.parse(line))
  return protocol.snapshot()
}

// Wire correlation never selects the handler. Match the proposal to a button
// in the accepted document before validating the routine's ordinary input.
export function validateAction(snapshot: A2UISnapshot, name: string, input: Value): void {
  if (!object(input) || !object(input.message ?? null) || !clientMessage()(input.message)) throw new Error('Invalid A2UI action message')
  const message = input.message as Record<string, Value>, action = message.action
  if (!object(action ?? null)) throw new Error('Expected an A2UI action')
  const selected = action as Record<string, Value>
  const button = snapshot.components.find(component => component.id === selected.sourceComponentId && component.component === 'Button')
  if (selected.surfaceId !== snapshot.surfaceId || selected.name !== name
    || (button?.action as {event:{name:string}} | undefined)?.event.name !== name)
    throw new Error('A2UI action differs from the selected button')
}
