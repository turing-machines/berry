import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {Ajv2020} from 'ajv/dist/2020.js'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {isObject, hasKeys} from '../../utils/object.ts'

type Component = {description:string;slots:string[];events:string[];schema:Record<string,Json>}
export const descriptor=immutable(JSON.parse(readFileSync(new URL('./dist/catalog.json',import.meta.url),'utf8'))) as {
  id:string;version:string;title:string;components:Record<string,Component>
}
export const clientBytes=readFileSync(new URL('./dist/client.js',import.meta.url))
export const styleBytes=readFileSync(new URL('./dist/style.css',import.meta.url))
const original=JSON.parse(readFileSync(new URL('./dist/catalog.json',import.meta.url),'utf8')) as Record<string,Json>
const {version,...definition}=original
if(createHash('sha256').update(JSON.stringify(definition)).update(clientBytes).update(styleBytes).update(readFileSync(new URL('./dist/stream.js',import.meta.url))).digest('hex')!==version)throw Error('Installed UI catalog artifacts do not match their version; rebuild the UI kit')
const ajv=new Ajv2020({strict:false,allErrors:false})
ajv.addFormat('uri',fullFormats.uri)
ajv.addFormat('email',fullFormats.email)
const validators=new Map(Object.entries(descriptor.components).map(([name,value])=>[name,ajv.compile(value.schema)]))
export type CatalogSpec = {root:string;elements:Record<string,{type:string;props:Record<string,Json>;children?:string[];on?:Record<string,Json>;visible?:Json}>;state:Record<string,Json>}
export const instructions=`For ordinary conversation UI, respond with a short explanation followed by ONE \`\`\`spec fence containing json-render JSONL patches, then close the fence. Each line is {"op":"add","path":"/root","value":"main"}, {"op":"add","path":"/state","value":{}}, or {"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Example"},"children":[]}}. add/replace/remove are supported. Start with a valid small tree and state; add complete children before attaching them for progressive preview. Never call show_ui for the same spec. The host admits the complete response; preview controls are inert. Elements contain type, props, optional children (IDs), visible and on. All component schemas are included here; no further loads are necessary. Omitted props use library defaults. Two-way values use {"$bindState":"/form/name"}; display values use {"$state":"/path"}. Initialize every referenced state path. Visibility accepts a boolean or {"$state":"/tab","eq":"details"}. Machine events use on:{press:{action:"submit",params:{action:"set_instance_state",input:{"$state":"/form"}}}}. In inline output params.action names an already granted Tool, with ONE accepted invocation per action, one call, two steps and a 30-second timeout. Input must match that Tool exactly. set_instance_state uses {key,version,value}; get/set_instance_state and send_instance_input bind this source instance, never the selected conversation. Read current durable state before preparing a write. Editing local state and changing tabs performs no machine work. Local actions setState, pushState, removeState and validateForm are supported. This finite profile rejects repeat, computed expressions, arbitrary functions, remote catalogs, action chains and confirmation flags. Draft Save/Load preserves local form state; domain data requires a bound action. For explicit repeated actions, prepared exports, custom labels or revision replacement, use show_ui({format:"json-render",document:{catalogId,catalogVersion,spec},title,fallback,actions,previous?}) with this exact catalog/version and explicit action limits. Both producers use the same validator, retention and outbox. Tabs update their bound value; use visible on child panels to select the active panel.`
  + `

State is a NESTED JSON object. JSON Pointer paths are references into it, not literal object keys.
For bindings /tab and /form/note, initialize with:
{"op":"add","path":"/state","value":{"tab":"edit","form":{"note":""}}}
Do not use keys "/tab" or "/form/note" in that object. To patch the same note later, use path "/state/form/note"; a binding uses "$state":"/form/note".
For get_instance_state/get_state, version 0 means the key does not yet exist. It is a valid version for the first user-submitted write. Bind that returned version directly; do not create a placeholder record before the user submits.
Check the completed tree: every child ID exists, each state pointer resolves, component props match the supplied schema, and each machine action names an available Tool.
Visible prose and component labels should describe the user's task and interaction. Keep state keys, revision numbers, Tool names and protocol details out of the interface unless the user asks about implementation. Explain any one-submission limit in ordinary language.`
const pathSchema={type:'string',pattern:'^/[^/]',maxLength:512}
const stateReference={type:'object',properties:{$state:pathSchema},required:['$state'],additionalProperties:false}
const objectSchema=(properties:Record<string,Json>,required=Object.keys(properties)):Json=>({type:'object',properties,required,additionalProperties:false})
const actionVariant=(action:string,params:Json):Json=>objectSchema({action:{const:action},params})
const actionSchema:Json={oneOf:[
  actionVariant('submit',objectSchema({action:{type:'string',pattern:'^[a-zA-Z][a-zA-Z0-9_-]{0,63}$'},input:{}})),
  actionVariant('setState',objectSchema({statePath:pathSchema,value:{}})),
  actionVariant('pushState',objectSchema({statePath:pathSchema,value:{},clearStatePath:pathSchema},['statePath','value'])),
  actionVariant('removeState',objectSchema({statePath:pathSchema,index:{type:'integer',minimum:0}})),
  actionVariant('validateForm',objectSchema({statePath:pathSchema})),
],description:'Machine actions always use action:"submit", params:{action:<bound UI action name>,input:<exact Tool input>}. Other actions only edit local state.'}
export const documentSchema:Json=objectSchema({catalogId:{const:descriptor.id},catalogVersion:{const:descriptor.version},
  spec:objectSchema({root:{type:'string'},state:{type:'object'},elements:{type:'object',maxProperties:256,additionalProperties:objectSchema({
    type:{enum:Object.keys(descriptor.components)},props:{type:'object',description:'Read this component\'s installed props schema using load.'},
    children:{type:'array',items:{type:'string'}},
    visible:{oneOf:[{type:'boolean'},objectSchema({$state:pathSchema,eq:{}})]},
    on:{type:'object',additionalProperties:actionSchema},
  },['type','props'])}})})
const envelope=ajv.compile(documentSchema as object)
function fail(message:string):never {throw Error('JSON-render: '+message)}
function pointer(path:unknown):string[] {
  if(typeof path!=='string' || !/^\/[^/]/.test(path) || path.length>512 || /~(?![01])/.test(path))fail('invalid state path')
  const parts=(path as string).slice(1).split('/').map(item=>item.replaceAll('~1','/').replaceAll('~0','~'))
  if(parts.some(item=>['__proto__','prototype','constructor'].includes(item)))fail('unsafe state path')
  return parts
}
function lookup(state:Json,path:unknown):Json {
  let current:Json=state
  for(const key of pointer(path)){
    if(!current || typeof current!=='object' || !Object.hasOwn(current,key))fail('uninitialized state binding: '+String(path))
    current=(current as Record<string,Json>)[key]!
  }
  return current
}
export function readDocument(bytes:Uint8Array):{spec:CatalogSpec;actions:string[]} {
  if(bytes.length>262144)fail('document exceeds 256 KiB')
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  if(!envelope(value))fail('invalid catalog, version or document: '+ajv.errorsText(envelope.errors))
  const spec=(value as {spec:CatalogSpec}).spec,actions=new Set<string>()
  if(!isObject(spec.elements) || Object.keys(spec.elements).length>256 || !spec.elements[spec.root])fail('invalid root or component allowance')
  const checkValue=(value:Json,depth=0):void=>{
    if(depth>32)fail('value depth exceeds 32')
    if(value && typeof value==='object')for(const [key,child] of Object.entries(value)){
      if(['__proto__','constructor','prototype'].includes(key))fail('unsafe object key')
      if(key.startsWith('$') && !['$state','$bindState'].includes(key))fail('unsupported expression: '+key)
      if(key==='$state' || key==='$bindState')pointer(child)
      checkValue(child,depth+1)
    }
  }
  checkValue(spec as unknown as Json)
  for(const [id,element] of Object.entries(spec.elements)){
    if(!id || id.length>128 || !isObject(element) || Object.keys(element).some(key=>!['type','props','children','on','visible'].includes(key))
      || !isObject(element.props) || element.children!==undefined && (!Array.isArray(element.children) || element.children.some(id=>typeof id!=='string')))fail('invalid element: '+id)
    const validate=validators.get(element.type)
    if(!validate || !validate(element.props))fail('invalid '+element.type+' props: '+ajv.errorsText(validate?.errors))
    const properties=descriptor.components[element.type]!.schema.properties as Record<string,{anyOf:Json[]}>
    for(const [name,prop] of Object.entries(element.props))if(isObject(prop) && ('$state' in prop || '$bindState' in prop)){
      const current=lookup(spec.state,prop.$state ?? prop.$bindState)
      if(!ajv.validate(properties[name]!.anyOf[0] as object,current))fail('incompatible binding for '+id+'.'+name)
    }
    if(element.visible!==undefined && typeof element.visible!=='boolean'){
      if(!isObject(element.visible) || !hasKeys(element.visible,['$state','eq']))fail('unsupported visibility')
      lookup(spec.state,(element.visible as {$state:Json}).$state)
    }
    if(element.on!==undefined){
      if(!isObject(element.on))fail('invalid events')
      for(const [event,binding] of Object.entries(element.on)){
        if(!descriptor.components[element.type]!.events.includes(event))fail('unsupported event: '+event)
        if(!isObject(binding) || Object.keys(binding).some(key=>!['action','params','preventDefault'].includes(key)) || !isObject(binding.params))fail('invalid action binding')
        const params=binding.params as Record<string,Json>
        if(binding.action==='submit'){
          if(!hasKeys(params,['action','input']) || typeof params.action!=='string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(params.action))fail('invalid submitted action')
          actions.add(params.action as string)
        }else if(['setState','pushState','removeState','validateForm'].includes(String(binding.action))){
          pointer(params.statePath)
          const current=lookup(spec.state,params.statePath)
          if(['pushState','removeState'].includes(String(binding.action)) && !Array.isArray(current))fail('array action requires an array state path')
          if(params.clearStatePath!==undefined)lookup(spec.state,params.clearStatePath)
        }else fail('unsupported action')
        const checkBindings=(value:Json):void=>{
          if(isObject(value) && '$state' in value){
            if(!ajv.validate(stateReference,value))fail('invalid action state reference')
            lookup(spec.state,value.$state)
          }else if(value && typeof value==='object')for(const child of Object.values(value))checkBindings(child)
        }
        checkBindings(params)
      }
    }
  }
  let count=0
  const visit=(id:string,ancestors:readonly string[]):void=>{
    if(++count>1024 || ancestors.length>=32)fail('rendered tree exceeds bounds')
    if(ancestors.includes(id) || !spec.elements[id])fail('cycle or missing child')
    for(const child of spec.elements[id]!.children ?? [])visit(child,[...ancestors,id])
  }
  visit(spec.root,[])
  for(const element of Object.values(spec.elements))for(const child of element.children ?? [])if(!spec.elements[child])fail('missing child')
  return {spec,actions:[...actions]}
}
