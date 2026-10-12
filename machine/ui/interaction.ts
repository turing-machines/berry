import {utf8Length} from '../../utils/utf8.ts'
import {jsonCodec} from '../memory/json.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {validateValue, type Schema} from '../control/tool-definition.ts'

export type FormValue = string | number | boolean | readonly string[]
export type FormField = Readonly<{id: string; label: string; description?: string; required: boolean; default?: FormValue} & (
  {type: 'string'; minLength?: number; maxLength?: number; format?: 'email' | 'uri' | 'date' | 'date-time'; choices?: readonly Readonly<{value: string; label: string; description?: string}>[]}
  | {type: 'number' | 'integer'; minimum?: number; maximum?: number}
  | {type: 'boolean'}
  | {type: 'multiple'; choices: readonly Readonly<{value: string; label: string; description?: string}>[]; minItems?: number; maxItems?: number}
)>
export type InteractionRequest = Readonly<{title: string; message: string; details?: string} & (
  {kind: 'form'; fields: readonly FormField[]} | {kind: 'link'; url: string}
  | {kind: 'terminal'; channel: string; use: string}
)>
export type InteractionAnswer = Readonly<{action: 'accept'; values?: Readonly<Record<string, FormValue>>} | {action: 'decline' | 'cancel'}>

const choices: Schema = {type:'array',minItems:1,maxItems:64,items:{type:'object',properties:{value:{type:'string'},label:{type:'string'},description:{type:'string'}},required:['value','label'],additionalProperties:false}}
const field = (type: string, properties: Record<string,Schema>, required: string[] = []): Schema => ({type:'object',properties:{
  id:{type:'string'},label:{type:'string'},description:{type:'string'},required:{type:'boolean'},type:{const:type},...properties},
  required:['id','label','required','type',...required],additionalProperties:false})
const boundSchema: Schema = {type:'integer',minimum:0,maximum:8192}
const fieldSchema: Schema = {oneOf:[
  field('string',{default:{type:'string'},minLength:boundSchema,maxLength:boundSchema,format:{enum:['email','uri','date','date-time']},choices}),
  ...(['number','integer'] as const).map(type=>field(type,{default:{type},minimum:{type:'number'},maximum:{type:'number'}})),
  field('boolean',{default:{type:'boolean'}}),
  field('multiple',{default:{type:'array',items:{type:'string'}},choices,minItems:boundSchema,maxItems:boundSchema},['choices']),
]}
const requestSchema = (kind: string, properties: Record<string,Schema>): Schema => ({type:'object',properties:{
  kind:{const:kind},title:{type:'string'},message:{type:'string'},details:{type:'string'},...properties},
  required:['kind','title','message',...Object.keys(properties)],additionalProperties:false})
export const interactionRequestSchema: Schema = {oneOf:[
  requestSchema('form',{fields:{type:'array',maxItems:16,items:fieldSchema}}),
  requestSchema('link',{url:{type:'string',description:'An HTTPS URL without credentials. Acceptance records consent, not external completion.'}}),
]}
export const terminalRequestSchema = requestSchema('terminal',{channel:{type:'string'},use:{type:'string'}})
export const interactionAnswerSchema: Schema = {oneOf:[
  {type:'object',properties:{action:{const:'accept'},values:{type:'object',description:'Only fields declared by this exact form; each value must match its field.'}},required:['action'],additionalProperties:false},
  {type:'object',properties:{action:{enum:['decline','cancel']}},required:['action'],additionalProperties:false},
]}

const text = (value: unknown, maximum: number, empty = false): value is string => typeof value === 'string' && (empty || !!value.trim()) && value.length <= maximum
const {immutable}=jsonCodec()
const bytes = (value: unknown) => utf8Length(JSON.stringify(value))
const bound = (value: unknown) => value === undefined || Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8192
const fail = (): never => {throw new Error('The interaction exceeds the supported form or link contract')}
const calendarDate = (value: string) => {
  const match=/^(\d{4})-(\d{2})-(\d{2})$/u.exec(value)
  if(!match)return false
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3])
  const days=[31,year%4===0 && (year%100!==0 || year%400===0) ? 29 : 28,31,30,31,30,31,31,30,31,30,31]
  return month>=1 && month<=12 && day>=1 && day<=days[month-1]!
}

// These are host-owned controls, independent of a protocol or generated page.
// Neither a field nor a link grants executable code or chooses the recipient.
export function readInteractionRequest(value: unknown, terminal = false): InteractionRequest {
  validateValue(value,terminal ? {oneOf:[interactionRequestSchema,terminalRequestSchema]} : interactionRequestSchema)
  if (!isObject(value) || !text(value.title, 256) || !text(value.message, 4000)
    || value.details!==undefined && !text(value.details,24000) || bytes(value) > 32768) return fail()
  if (terminal && value.kind==='terminal' && hasKeys(value,['kind','title','message','channel','use'],['details'])
    && text(value.channel,64) && /^[a-z][a-z0-9-]*$/u.test(value.channel) && text(value.use,256)) return immutable(value) as InteractionRequest
  if (value.kind === 'link' && hasKeys(value, ['kind', 'title', 'message', 'url'], ['details']) && text(value.url, 8192)) {
    const url = new URL(value.url)
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname || /[\u0000-\u0020\u007f]/u.test(value.url)) return fail()
    return immutable(value) as InteractionRequest
  }
  if (value.kind !== 'form' || !hasKeys(value, ['kind', 'title', 'message', 'fields'], ['details']) || !Array.isArray(value.fields)
    || value.fields.length > 16 || new Set(value.fields.map(item => isObject(item) ? item.id : null)).size !== value.fields.length) return fail()
  for (const field of value.fields) {
    if (!isObject(field) || !text(field.id, 256) || !text(field.label, 300) || typeof field.required !== 'boolean'
      || field.description !== undefined && !text(field.description, 2000, true)) return fail()
    const keys = field.type === 'string' ? ['minLength', 'maxLength', 'format', 'choices'] : field.type === 'multiple' ? ['choices', 'minItems', 'maxItems']
      : field.type === 'number' || field.type === 'integer' ? ['minimum', 'maximum'] : field.type === 'boolean' ? [] : null
    if (!keys || !hasKeys(field, ['id', 'label', 'required', 'type'], ['description', 'default', ...keys])) return fail()
    if (field.type === 'string' && (!bound(field.minLength) || !bound(field.maxLength)
      || Number(field.minLength ?? 0) > Number(field.maxLength ?? 8192)
      || field.format !== undefined && !['email', 'uri', 'date', 'date-time'].includes(String(field.format)))) return fail()
    if (field.type === 'multiple' && (!bound(field.minItems) || !bound(field.maxItems)
      || Number(field.minItems ?? 0) > Number(field.maxItems ?? 64) || !Array.isArray(field.choices))) return fail()
    if (['number', 'integer'].includes(String(field.type)) && ([field.minimum, field.maximum].some(value => value !== undefined && (typeof value !== 'number' || !Number.isFinite(value)))
      || field.minimum !== undefined && field.maximum !== undefined && Number(field.minimum) > Number(field.maximum))) return fail()
    if (field.choices !== undefined && (!Array.isArray(field.choices) || !field.choices.length || field.choices.length > 64
      || new Set(field.choices.map(item => isObject(item) ? item.value : null)).size !== field.choices.length
      || field.choices.some(item => !isObject(item) || !hasKeys(item, ['value', 'label'], ['description']) || !text(item.value, 1024, true)
        || !text(item.label, 300) || item.description !== undefined && !text(item.description, 2000, true)))) return fail()
    if (field.default !== undefined) validateFormValue(field as FormField, field.default)
  }
  return immutable(value) as InteractionRequest
}

export function validateFormValue(field: FormField, value: unknown): asserts value is FormValue {
  const invalid = () => {throw new Error('Check the value for ' + field.label)}
  if (field.type === 'boolean') {if (typeof value !== 'boolean') invalid(); return}
  if (field.type === 'number' || field.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || field.type === 'integer' && !Number.isSafeInteger(value)
      || field.minimum !== undefined && Number(value) < field.minimum || field.maximum !== undefined && Number(value) > field.maximum) invalid()
    return
  }
  if (field.type === 'multiple') {
    if (!Array.isArray(value) || value.length < (field.minItems ?? 0) || value.length > (field.maxItems ?? 64)
      || new Set(value).size !== value.length || value.some(item => !field.choices.some(choice => choice.value === item))) invalid()
    return
  }
  if (field.type !== 'string' || typeof value !== 'string') return invalid()
  const length = [...value].length
  if (length < (field.minLength ?? 0) || length > (field.maxLength ?? 8192) || field.choices && !field.choices.some(choice => choice.value === value)) invalid()
  if (field.format === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)) invalid()
  if (field.format === 'uri') {try {new URL(value)} catch {invalid()}}
  if (field.format === 'date' && !calendarDate(value)) invalid()
  if (field.format === 'date-time') {
    const match=/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/iu.exec(value)
    if(!match || !calendarDate(match[1]!) || Number(match[2])>23 || Number(match[3])>59 || Number(match[4])>60 || Number(match[5] ?? 0)>23 || Number(match[6] ?? 0)>59) invalid()
  }
}

export function readInteractionAnswer(request: InteractionRequest, value: unknown): InteractionAnswer {
  if (!isObject(value) || !['accept', 'decline', 'cancel'].includes(String(value.action))) return fail()
  if (value.action !== 'accept' || request.kind !== 'form') {
    if (!hasKeys(value, ['action'])) return fail()
    return immutable(value) as InteractionAnswer
  }
  if (!hasKeys(value, ['action', 'values']) || !isObject(value.values) || bytes(value.values) > 32768
    || Object.keys(value.values).some(id => !request.fields.some(field => field.id === id))) return fail()
  for (const field of request.fields) {
    if (!Object.hasOwn(value.values, field.id)) {if (field.required) throw new Error('Complete ' + field.label); continue}
    validateFormValue(field, value.values[field.id])
  }
  return immutable(value) as InteractionAnswer
}

export function interactionDefaults(request: InteractionRequest): Record<string, FormValue> {
  return request.kind === 'form' ? Object.fromEntries(request.fields.flatMap(field => field.default === undefined ? [] : [[field.id, field.default]])) : {}
}
