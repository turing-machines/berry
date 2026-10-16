import type {CreateElicitationRequest, PermissionOption, RequestPermissionRequest, ToolKind} from '@agentclientprotocol/sdk'
import {readInteractionRequest, type InteractionRequest} from '../../machine/ui/interaction.ts'
import {readInputRequest, type InputRequest} from '../../machine/ui/input.ts'
import {workingFolder} from './presentation.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// Protocol declarations become inert common controls. No ACP type or runtime
// identity reaches the renderer. Unsupported constraints are refused intact.
export function elicitationRequest(params: CreateElicitationRequest, title: string): InteractionRequest {
  if (params.mode==='url') return readInteractionRequest({kind:'link',title,message:params.message,url:params.url})
  if (params.mode!=='form' || !isObject(params.requestedSchema)) throw new Error('Unsupported elicitation mode')
  const schema=params.requestedSchema
  if (!hasKeys(schema,[],['type','title','description','properties','required','_meta']) || schema.type!==undefined && schema.type!=='object'
    || schema.properties!==undefined && !isObject(schema.properties) || schema.required!=null && (!Array.isArray(schema.required)
      || schema.required.some(id=>typeof id!=='string' || !Object.hasOwn(schema.properties ?? {},id)) || new Set(schema.required).size!==schema.required.length))
    throw new Error('Unsupported elicitation schema')
  const fields=Object.entries(schema.properties ?? {}).map(([id,value])=>{
    if (!isObject(value)) throw new Error('Unsupported elicitation field')
    const field=Object.fromEntries(Object.entries(value).filter(([,value])=>value!=null))
    const allowed=field.type==='string' ? ['minLength','maxLength','format','enum','oneOf'] : field.type==='array' ? ['items','minItems','maxItems']
      : field.type==='number' || field.type==='integer' ? ['minimum','maximum'] : field.type==='boolean' ? [] : undefined
    if (!allowed || !hasKeys(field,['type'],['title','description','default','_meta',...allowed])) throw new Error('Unsupported elicitation field or constraint')
    const {title:label,description,default:initial,type,_meta:_,...constraints}=field
    const common={id,label:label ?? id,...(description===undefined ? {} : {description}),required:Array.isArray(schema.required) && schema.required.includes(id),
      ...(initial===undefined ? {} : {default:initial})}
    const choices=(items:Record<string,unknown>,key:'oneOf'|'anyOf')=>{
      if (items.enum!==undefined && items[key]!==undefined) throw new Error('Conflicting elicitation choices')
      if (items.enum!==undefined) {
        if (!Array.isArray(items.enum)) throw new Error('Invalid elicitation choices')
        return items.enum.map(value=>({value,label:value}))
      }
      if (!Array.isArray(items[key])) throw new Error('Invalid elicitation choices')
      return items[key].map(option=>{
        if (!isObject(option) || !hasKeys(option,['const','title'],['description','_meta'])) throw new Error('Invalid elicitation choice')
        return {value:option.const,label:option.title,...(option.description==null ? {} : {description:option.description})}
      })
    }
    if (type==='array') {
      const {items,...bounds}=constraints
      if (!isObject(items) || !hasKeys(items,[],['type','enum','anyOf','_meta']) || items.type!==undefined && items.type!=='string') throw new Error('Unsupported elicitation items')
      return {...common,type:'multiple',...bounds,choices:choices(items,'anyOf')}
    }
    if (type==='string') {
      const {enum:values,oneOf,...bounds}=constraints
      return {...common,type,...bounds,...(values!==undefined || oneOf!==undefined ? {choices:choices(constraints,'oneOf')} : {})}
    }
    return {...common,type,...constraints}
  })
  return readInteractionRequest({kind:'form',title,message:params.message,fields})
}

// What an operation does, by its ACP tool kind, in the person's words.
const actions: Readonly<Partial<Record<ToolKind, string>>> = {read: 'read this', edit: 'make this change', delete: 'delete this',
  move: 'move this', search: 'search for this', execute: 'run this command', fetch: 'fetch this'}

// A native permission is one plain question. The operation's own title is its
// subject, unless the person already sees it as the step just above, and the
// agent's once-options, as the agent names them, answer it.
export function permissionRequest(params: RequestPermissionRequest, options: readonly PermissionOption[], agent: string, cwd: string, shown: boolean): InputRequest {
  const {kind, title, rawInput} = params.toolCall
  const subject = shown ? '' : workingFolder(cwd)(title?.trim() || (isObject(rawInput) && typeof rawInput.command === 'string' ? rawInput.command : ''))
  return readInputRequest({question: `Allow ${agent} to ${kind && actions[kind] || 'do this'}?`, ...(subject ? {details: subject} : {}),
    options: options.map((option, index) => ({id: 'choice_' + index, label: option.name})), multiple: false, allowText: false})
}
