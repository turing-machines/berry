import type {BindingDefinition} from '../linking/binding.ts'
import {valuePageBytes} from '../memory/value.ts'
import {Content} from '../memory/content.ts'
import {filePartFields} from '../memory/file.ts'
import type {Reference} from '../memory/reference.ts'
import {contextReader} from '../models/tool-result.ts'
import {failure, outcomeSchema} from '../control/outcome.ts'

export type ContextQuery = Readonly<{input?: true; call?: string; offset?: number; limit?: number}> | Readonly<{binding: string; before?: string}>

const call = {type: 'string', minLength: 1} as const
const status = outcomeSchema.properties.status
const bytes = {type: 'integer', minimum: 0} as const
const end = {type: 'null'} as const
const page = {text: {type: 'string', maxLength: valuePageBytes}, bytes, next: {anyOf: [bytes, end]}} as const
const media = {parts: {type: 'array', items: {type: 'object', properties: filePartFields, required: Object.keys(filePartFields)}}} as const
export const contextOperation = {...contextReader, requirement: new Content({kind: contextReader.id}, 1024),
  description: 'Read caller input, public context, or a direct child result by call ID. Prior media stays available by reference. Pass file alone to view it again. To compare files, request them in the same turn. Use parent:true for delegated input or calls. Running calls return pending. Offsets and limits count UTF-8 bytes. A seek starts at the containing character. Continue at next.',
  output: {oneOf: [page, {...page, call, status}, media, {call, status: {const: 'pending'}}].map(properties => ({
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false}))}} as const

const list = 'context_list'
export const contextListOperation = {id: list, requirement: new Content({kind: list}, 1024),
  description: 'Find finished direct calls by local tool name, newest first. For a named routine invoked through call, use the routine name. Items preview its arguments. Pass next as before for another page, or use the call ID with context_read for the original result.',
  input: {type: 'object', required: ['binding'], additionalProperties: false,
    properties: {binding: {type: 'string', minLength: 1}, before: call}},
  output: {type: 'object', required: ['items', 'next'], additionalProperties: false, properties: {
    items: {type: 'array', items: {type: 'object', required: ['call', 'status', 'arguments'], additionalProperties: false,
      properties: {call, status, partial: {const: true, description: 'The argument preview is incomplete.'}, arguments: {type: 'string', description: 'UTF-8 preview of the original arguments.'}}}},
    next: {anyOf: [call, end]}}}} as const

export const contextBindings: readonly BindingDefinition[] = [contextOperation, contextListOperation].map(({requirement, ...operation}) => ({...operation, body: requirement.value,
  executor: {observation: true, readsCaller: true, async execute(ctx) {
    try {
      const input = ctx.input as {file: Reference} | (ContextQuery & {parent?: true})
      if ('file' in input) {
        const {filename, mediaType, bytes} = await ctx.content.open(input.file.$ref, ctx.signal)
        return {status: 'completed', value: {parts: [{file: input.file, filename, mediaType, bytes}]}}
      }
      if (!ctx.callerGrant?.observe) throw new Error('Caller context is unavailable')
      const {parent, ...query} = input
      return {status: 'completed', value: await ctx.callerGrant.observe(query, parent)}
    } catch (error) {return {status: 'failed', value: failure(error)}}
  }}}))
