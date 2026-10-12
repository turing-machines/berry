import {immutable, type Json} from '../../machine/memory/value.ts'
import {actionName} from '../../machine/ui/content.ts'

export const catalogId = 'urn:berry:a2ui:forms:1'
const common = 'https://a2ui.org/specification/v0_9/common_types.json#/$defs/'
const id = {$ref: common + 'ComponentId', minLength:1, maxLength:128}
const path = {type:'object',properties:{path:{type:'string',pattern:'^/',maxLength:512}},required:['path'],additionalProperties:false}
const string = {oneOf:[{type:'string',maxLength:16000},path]}
const boolean = {oneOf:[{type:'boolean'},path]}
const children = {allOf:[{$ref:common+'ChildList'},{type:'array',maxItems:256,items:id}]}
const component = (name: string, properties: Record<string, Json>, required: string[]) => ({type:'object',
  properties:{id,component:{const:name},...properties},required:['id','component',...required],additionalProperties:false})
const action = {
  type:'object', required:['event'], additionalProperties:false,
  properties:{event:{
    type:'object', required:['name'], additionalProperties:false,
    properties:{
      name:{type:'string',pattern:actionName.source},
      context:{type:'object',maxProperties:32,additionalProperties:{oneOf:[{type:['string','number','boolean','null']},path]}},
    },
  }},
}
const components = {
  Text:component('Text',{text:string,variant:{enum:['h1','h2','h3','h4','h5','caption','body']}},['text']),
  Column:component('Column',{children},['children']), Row:component('Row',{children},['children']),
  Card:component('Card',{child:id},['child']), Divider:component('Divider',{},[]),
  TextField:component('TextField',{label:string,value:path,variant:{enum:['shortText','longText']}},['label','value']),
  CheckBox:component('CheckBox',{label:string,value:{allOf:[boolean,path]}},['label','value']),
  ChoicePicker:component('ChoicePicker',{value:path,variant:{enum:['mutuallyExclusive','multipleSelection']},
    options:{type:'array',minItems:1,maxItems:64,items:{type:'object',properties:{label:string,value:{type:'string',minLength:1,maxLength:256}},required:['label','value'],additionalProperties:false}}},['value','variant','options']),
  Button:component('Button',{child:id,variant:{enum:['default','primary','borderless']},action},['child','action']),
}

// A named, intentionally finite catalog; never advertise the upstream Basic
// Catalog while silently dropping unsupported components or functions.
export const catalog: Json = immutable({$schema:'https://json-schema.org/draft/2020-12/schema',$id:catalogId,catalogId,components,functions:{},
  $defs:{anyComponent:{oneOf:Object.values(components)},anyFunction:false,theme:{type:'object',maxProperties:0}}})
export const capabilities = immutable({supportedCatalogIds:[catalogId]})
