import {validateValue, type Schema} from '../control/tool-definition.ts'
import {immutable} from '../memory/value.ts'

// Content and response semantics, independent of models, placement and transport.
export type InputRequest = Readonly<{question:string; details?:string; options:readonly Readonly<{id:string;label:string}>[]; multiple:boolean; allowText:boolean}>
export type InputAnswer = Readonly<{status:'answered'|'declined'; selected:readonly string[]; text:string}>
export const inputRequestSchema: Schema = {type:'object',properties:{question:{type:'string',description:'One self-contained question stating the missing decision or information. Nonempty, at most 2000 characters; provide enough context for the user to answer without inspecting execution logs.'},
  details:{type:'string',description:'Optional exact subject of the question shown apart from it, such as the command or change to approve. At most 24000 characters.'},
  options:{type:'array',description:'At most 16 distinct choices. Empty is allowed only with allowText:true. Use concrete, distinguishable labels; do not encode an assumed user answer.',items:{type:'object',properties:{id:{type:'string',description:'Stable unique option ID, 1–64 ASCII letters, digits, underscores or hyphens. The answer returns this ID.'},label:{type:'string',description:'Nonempty user-facing choice text, at most 300 characters. Explain the meaningful difference from the other choices.'}},required:['id','label'],additionalProperties:false}},
  multiple:{type:'boolean',description:'True allows several selected option IDs; false allows at most one. Supply explicitly.'},allowText:{type:'boolean',description:'True permits a free-text answer. Set true when predefined choices may not cover the user intent; required when options is empty. Supply explicitly.'}},required:['question','options','multiple','allowText'],additionalProperties:false}
export const inputAnswerSchema: Schema = {type:'object',properties:{status:{type:'string',enum:['answered','declined']},
  selected:{type:'array',items:{type:'string'}},text:{type:'string'}},required:['status','selected','text'],additionalProperties:false}

export function readInputRequest(value: unknown): InputRequest {
  validateValue(value,inputRequestSchema)
  const request=value as InputRequest
  if (!request.question.trim() || request.question.length>2000 || request.details!==undefined && (!request.details.trim() || request.details.length>24000) || request.options.length>16
    || !request.options.length && !request.allowText
    || new Set(request.options.map(option=>option.id)).size!==request.options.length
    || request.options.some(option=>! /^[a-zA-Z0-9_-]{1,64}$/.test(option.id) || !option.label.trim() || option.label.length>300)) throw new Error(`Invalid input question or options: question length=${request.question.length}, option count=${request.options.length}, allowText=${request.allowText}. Use a nonempty question of at most 2000 characters, at most 16 choices with distinct IDs matching [a-zA-Z0-9_-]{1,64}, and nonempty labels of at most 300 characters. Empty choices require allowText:true.`)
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
