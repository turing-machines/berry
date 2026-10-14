import {readFileSync,existsSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {Ajv2020} from 'ajv/dist/2020.js'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {isReference} from '../../machine/memory/memory.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {readContent} from '../../machine/ports/content.ts'
import {actionName} from '../../machine/ui/content.ts'

type Component = {description:string;slots:string[];events:string[];schema:Record<string,Json>}
export type CatalogSpec = {root:string;elements:Record<string,{type:string;props:Record<string,Json>;children?:string[];on?:Record<string,Json>;visible?:Json}>;state:Record<string,Json>}
export type CatalogArtifacts = Readonly<{descriptor:string;client:Uint8Array;style:Uint8Array;stream:Uint8Array}>
export function readCatalogArtifacts(directory=new URL('./dist/',import.meta.url)):CatalogArtifacts {
  return {descriptor:readFileSync(new URL('catalog.json',directory),'utf8'),client:readFileSync(new URL('client.js',directory)),
    style:readFileSync(new URL('style.css',directory)),stream:readFileSync(new URL('stream.js',directory))}
}
const streamRuntime=readFileSync(new URL('./dist/stream.js',import.meta.url))
function schemaCompiler() {
  const ajv=new Ajv2020({strict:false,allErrors:false})
  ajv.addFormat('uri',fullFormats.uri)
  ajv.addFormat('email',fullFormats.email)
  return {ajv,compile(schema:Json) {
    const key=address(schema)
    if(!ajv.getSchema(key))ajv.addSchema(schema as object,key)
    return ajv.getSchema(key)!
  }}
}
export function createCatalog(artifacts:CatalogArtifacts) {return readCatalog(artifacts,schemaCompiler())}
function readCatalog(artifacts:CatalogArtifacts,{ajv,compile}:ReturnType<typeof schemaCompiler>) {
if(!Buffer.from(artifacts.stream).equals(streamRuntime))throw Error('UI catalog requires a different stream protocol implementation')
const original=JSON.parse(artifacts.descriptor) as Record<string,Json>
const {version,...definition}=original
const clientBytes=Buffer.from(artifacts.client),styleBytes=Buffer.from(artifacts.style)
if(createHash('sha256').update(JSON.stringify(definition)).update(clientBytes).update(styleBytes).update(artifacts.stream).digest('hex')!==version)throw Error('Installed UI catalog artifacts do not match their version; rebuild the UI kit')
const descriptor=immutable(original) as {id:string;version:string;title:string;components:Record<string,Component>}
// Opening the catalog verifies its artifacts; each props schema compiles when a
// document first uses that component type.
const validators=new Map<string,ReturnType<typeof compile>>()
const validator=(type:string)=>{
  if(!Object.hasOwn(descriptor.components,type))return undefined
  let validate=validators.get(type)
  if(!validate)validators.set(type,validate=compile(descriptor.components[type]!.schema))
  return validate
}

const instructions=`Installed catalog
Catalog ID: ${descriptor.id}
Catalog version: ${descriptor.version}
All component schemas are included here. Select props, slots and events from the matching component definition; no further schema loads are necessary. Omitted props use library defaults.

Conversation output
Respond with a short explanation followed by ONE \`\`\`spec fence containing json-render JSONL patches, then close the fence. Each line is a complete JSON object; supported operations are add, replace and remove.
{"op":"add","path":"/root","value":"main"}
{"op":"add","path":"/state","value":{}}
{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Example"},"children":[]}}
Start with a valid small tree and state. Add complete children before attaching them for progressive preview. The host admits the complete response; preview controls are inert. Never call machine.ui.publish for the same inline spec.

Tree and state
Elements contain type, props and optional children (element IDs), visible and on. Every child ID must exist; avoid cycles. Two-way values use {"$bindState":"/form/name"}; display values use {"$state":"/path"}. Initialize every referenced state path with a value of the type expected by its component.
State is a NESTED JSON object. JSON Pointer paths refer into it, not to literal object keys. For bindings /tab and /form/note, initialize:
{"op":"add","path":"/state","value":{"tab":"edit","form":{"note":""}}}
Do not use keys "/tab" or "/form/note" in that object. A later patch uses path "/state/form/note"; a binding uses "$state":"/form/note".
Visibility accepts a boolean or {"$state":"/tab","eq":"details"}. Tabs update their bound value; use visible on child panels to select the active panel.

Actions and durable effects
Machine events use on:{press:{action:"submit",params:{action:"machine.instance.state.write",input:{"$state":"/form"}}}}. params.input must resolve to the exact schema of that action; machine.instance.state.write requires {key,version,value}, so the example /form must contain all three fields.
For inline output, params.action names an already granted Tool with ONE accepted invocation per action, one call, two steps and a 30-second timeout. A visible button does not prove that it was submitted or that its Tool succeeded.
get/machine.instance.state.write and machine.instance.send bind this source instance, never the selected conversation. Read current durable state before preparing a write. Version 0 from machine.instance.state.read/machine.state.read means the key does not exist and is valid for the first submitted write; bind it directly without creating a placeholder record.
Local actions setState, pushState, removeState and validateForm edit only local state. Editing fields or changing tabs performs no machine work. Draft Save/Load preserves local form state; domain data requires a bound action.
${descriptor.components.AgentPermissions ? `
Conversation permissions
When the user needs Tool access in this conversation, offer AgentPermissions with reason and suggestedTools using exact IDs observed in machine.catalog.read. The installed component reads current choices from Berry and applies the user's confirmation directly, without navigating settings. Suggestions do not preselect or grant new access. Do not bind a grant Tool or claim success from the rendered card. A busy response keeps its accepted permissions; the new selection applies after it finishes, preserving the conversation. Provider login and machine availability are separate from an agent grant.
` : ''}
Explicit publication
For repeated actions, prepared exports, custom labels or revision replacement, use machine.ui.publish({format:"json-render",document:{catalogId,catalogVersion,spec},title,fallback,actions,previous?}) with the exact catalog identity above and explicit action limits. Both producers use the same validator, retention and outbox. Keep the returned surface/revision for subsequent inspection or replacement.

Supported profile and final checks
This finite profile rejects repeat, computed expressions, arbitrary functions, remote catalogs, action chains and confirmation flags.
Check the complete tree: every child exists, each state pointer resolves, props match the component schema, and every machine action names an available Tool with correctly typed input.
Visible prose and labels describe the user's task and interaction. Keep state keys, revision numbers, Tool names and protocol details out of the interface unless the user asks about implementation. Explain a one-submission limit in ordinary language.`
const pathSchema={type:'string',pattern:'^/[^/]',maxLength:512}
const stateReference={type:'object',properties:{$state:pathSchema},required:['$state'],additionalProperties:false}
const objectSchema=(properties:Record<string,Json>,required=Object.keys(properties)):Json=>({type:'object',properties,required,additionalProperties:false})
const actionVariant=(action:string,params:Json):Json=>objectSchema({action:{const:action},params})
const actionSchema:Json={oneOf:[
  actionVariant('submit',objectSchema({action:{type:'string',pattern:actionName.source},input:{}})),
  actionVariant('setState',objectSchema({statePath:pathSchema,value:{}})),
  actionVariant('pushState',objectSchema({statePath:pathSchema,value:{},clearStatePath:pathSchema},['statePath','value'])),
  actionVariant('removeState',objectSchema({statePath:pathSchema,index:{type:'integer',minimum:0}})),
  actionVariant('validateForm',objectSchema({statePath:pathSchema})),
],description:'Machine actions always use action:"submit", params:{action:<bound UI action name>,input:<exact Tool input>}. Other actions only edit local state.'}
const documentSchema:Json=immutable(objectSchema({catalogId:{const:descriptor.id},catalogVersion:{const:descriptor.version},
  spec:objectSchema({root:{type:'string'},state:{type:'object'},elements:{type:'object',maxProperties:256,additionalProperties:objectSchema({
    type:{enum:Object.keys(descriptor.components)},props:{type:'object',description:'Use the props schema included for this exact component type in the installed catalog. Bind only fields that accept state references; initialize their values with the required type.'},
    children:{type:'array',items:{type:'string'}},
    visible:{oneOf:[{type:'boolean'},objectSchema({$state:pathSchema,eq:{}})]},
    on:{type:'object',additionalProperties:actionSchema},
  },['type','props'])}})}))
let envelope:ReturnType<typeof compile>|undefined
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
    if(!current || typeof current!=='object' || !Object.hasOwn(current,key))fail('uninitialized state binding: '+String(path)+'. Initialize this nested path in spec.state before referring to it. Pointer strings are not literal state object keys.')
    current=(current as Record<string,Json>)[key]!
  }
  return current
}
function readDocument(bytes:Uint8Array):{spec:CatalogSpec;actions:string[]} {
  if(bytes.length>262144)fail('document exceeds 256 KiB')
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  envelope??=compile(documentSchema)
  if(!envelope(value))fail('invalid catalog, version or document: '+ajv.errorsText(envelope.errors))
  const spec=(value as {spec:CatalogSpec}).spec,actions=new Set<string>()
  if(!isObject(spec.elements) || Object.keys(spec.elements).length>256 || !spec.elements[spec.root])fail('invalid root or component allowance')
  const checkValue=(value:Json,depth=0):void=>{
    if(depth>32)fail('value depth exceeds 32')
    // Content references are literal data, not renderer expressions. Admission
    // here never dereferences them or grants a file read.
    if(isReference(value))return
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
    const validate=validator(element.type)
    if(!validate || !validate(element.props))fail('invalid '+element.type+' props at element '+id+': '+ajv.errorsText(validate?.errors)+'. Use the included props schema for this component type; do not transfer props from a similarly named library component.')
    const properties=descriptor.components[element.type]!.schema.properties as Record<string,{anyOf:Json[]}>
    for(const [name,prop] of Object.entries(element.props))if(isObject(prop) && ('$state' in prop || '$bindState' in prop)){
      const current=lookup(spec.state,prop.$state ?? prop.$bindState)
      if(!compile(properties[name]!.anyOf[0]!)(current))fail('incompatible binding for '+id+'.'+name+': state path '+String(prop.$state ?? prop.$bindState)+'. Initialize the path with the value type required by this component prop.')
    }
    if(element.type==='ReferenceChip'){
      const prop=element.props.reference
      const reference=isObject(prop) && ('$state' in prop || '$bindState' in prop) ? lookup(spec.state,prop.$state ?? prop.$bindState) : prop
      if(isObject(reference) && reference.kind==='file')try {readContent({parts:[reference.part!]})}
      catch(error){fail('invalid attachment at '+id+': '+(error instanceof Error ? error.message : String(error)))}
    }
    if(element.visible!==undefined && typeof element.visible!=='boolean'){
      if(!isObject(element.visible) || !hasKeys(element.visible,['$state','eq']))fail('unsupported visibility')
      lookup(spec.state,(element.visible as {$state:Json}).$state)
    }
    if(element.on!==undefined){
      if(!isObject(element.on))fail('invalid events')
      for(const [event,binding] of Object.entries(element.on)){
        if(!descriptor.components[element.type]!.events.includes(event))fail('unsupported event: '+event+' at '+id+' ('+element.type+'). Available events: '+JSON.stringify(descriptor.components[element.type]!.events))
        if(!isObject(binding) || Object.keys(binding).some(key=>!['action','params','preventDefault'].includes(key)) || !isObject(binding.params))fail('invalid action binding')
        const params=binding.params as Record<string,Json>
        if(binding.action==='submit'){
          if(!hasKeys(params,['action','input']) || typeof params.action!=='string' || !actionName.test(params.action))fail('invalid submitted action')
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
    if(ancestors.includes(id) || !spec.elements[id])fail('cycle or missing child: '+id+'; ancestor path: '+ancestors.join(' -> ')+'. Define each referenced element and keep child edges acyclic.')
    for(const child of spec.elements[id]!.children ?? [])visit(child,[...ancestors,id])
  }
  visit(spec.root,[])
  for(const element of Object.values(spec.elements))for(const child of element.children ?? [])if(!spec.elements[child])fail('missing child')
  return {spec,actions:[...actions]}
}

// Verified artifact bytes remain private; each consumer owns its materialization.
return Object.freeze({descriptor,get clientBytes(){return Buffer.from(clientBytes)},
  get styleBytes(){return Buffer.from(styleBytes)},instructions,documentSchema,readDocument})
}
export type JsonRenderCatalog=ReturnType<typeof createCatalog>
export const catalog=createCatalog(readCatalogArtifacts())
export const {descriptor,clientBytes,styleBytes,instructions,documentSchema,readDocument}=catalog

// Trusted distribution resources only. Documents and remote catalogs cannot
// register renderer bytes. Every snapshot uses this same admission code.
let distributionCatalogs:readonly JsonRenderCatalog[] | undefined
export function readCapturedCatalogs(directory?:URL):readonly JsonRenderCatalog[] {
  // Installed resources are fixed for this process's distribution. Share only
  // verified immutable catalogs; document reads and byte exports remain owned
  // by each caller. Explicit artifact readers always verify their supplied path.
  if(directory===undefined)return distributionCatalogs??=Object.freeze(readCapturedCatalogs(new URL('./dist/captured/',import.meta.url)))
  if(!existsSync(directory))return []
  // Captured catalogs share many identical component schemas. Compile each
  // exact schema once in this resource set, while retaining every version.
  const compiler=schemaCompiler()
  return readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)).map(entry=>{
    if(!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name))throw Error('Invalid captured UI catalog resource')
    const selected=readCatalog(readCatalogArtifacts(new URL(entry.name+'/',directory)),compiler)
    if(selected.descriptor.version!==entry.name)throw Error('Captured UI catalog identity differs from its resource name')
    return selected
  })
}
