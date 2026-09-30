import {validateValue, type Schema} from '../control/tool-definition.ts'
import {immutable} from '../memory/value.ts'

// Content and response semantics, independent of models, placement and transport.
export type InputRequest = Readonly<{question:string; options:readonly Readonly<{id:string;label:string}>[]; multiple:boolean; allowText:boolean}>
export type InputAnswer = Readonly<{status:'answered'|'declined'; selected:readonly string[]; text:string}>
export const inputRequestSchema: Schema = {type:'object',properties:{question:{type:'string'},
  options:{type:'array',items:{type:'object',properties:{id:{type:'string'},label:{type:'string'}},required:['id','label'],additionalProperties:false}},
  multiple:{type:'boolean'},allowText:{type:'boolean'}},required:['question','options','multiple','allowText'],additionalProperties:false}
export const inputAnswerSchema: Schema = {type:'object',properties:{status:{type:'string',enum:['answered','declined']},
  selected:{type:'array',items:{type:'string'}},text:{type:'string'}},required:['status','selected','text'],additionalProperties:false}

export function readInputRequest(value: unknown): InputRequest {
  validateValue(value,inputRequestSchema)
  const request=value as InputRequest
  if (!request.question.trim() || request.question.length>2000 || request.options.length>16
    || !request.options.length && !request.allowText
    || new Set(request.options.map(option=>option.id)).size!==request.options.length
    || request.options.some(option=>! /^[a-zA-Z0-9_-]{1,64}$/.test(option.id) || !option.label.trim() || option.label.length>300)) throw new Error('Invalid input question or options')
  return immutable(request)
}

export function readInputAnswer(request: InputRequest, value: unknown): InputAnswer {
  validateValue(value,inputAnswerSchema)
  const answer=value as InputAnswer
  if (answer.text.length>8000 || new Set(answer.selected).size!==answer.selected.length
    || answer.selected.some(id=>!request.options.some(option=>option.id===id))
    || !request.multiple && answer.selected.length>1 || !request.allowText && answer.text!==''
    || answer.status==='declined' && (answer.selected.length>0 || answer.text!=='')
    || answer.status==='answered' && !answer.selected.length && !answer.text.trim()) throw new Error('Answer does not match the requested input')
  return immutable(answer)
}
