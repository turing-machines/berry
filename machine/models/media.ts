import {validateValue, type Schema} from '../control/tool-definition.ts'
import {immutable, type Json} from '../memory/value.ts'
import {isObject} from '../../utils/object.ts'
import type {MediaGenerationDescriptor} from './descriptor.ts'

const ref: Schema = {type: 'object', properties: {$ref: {type: 'string'}}, required: ['$ref'], additionalProperties: false}

/** The one media generation input, whoever supplies the model: a prompt, at
 * most four reference images or ordered video frames, and model settings. */
export function mediaInput(operation: MediaGenerationDescriptor['operation'], settings: Schema): Schema {
  return {type: 'object', properties: {prompt: {type: 'string'}, reference: ref,
    references: {type: 'array', items: ref}, settings,
    ...(operation === 'video-generation' ? {first_frame: ref, last_frame: ref} : {})}, required: ['prompt'], additionalProperties: false}
}

/** Validates one request and merges its settings over the configured ones. */
export function readMediaInput(descriptor: MediaGenerationDescriptor, input: Json, settings: Readonly<Record<string, Json>>): Json {
  validateValue(input, descriptor.input)
  if (!isObject(input) || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 8000)
    throw new Error('Media prompt must contain 1–8,000 characters')
  const configured = {...settings, ...(isObject(input.settings) ? input.settings : {})}
  validateValue(configured, descriptor.settings)
  const references = mediaReferences(input)
  if (references.length > 4 || references.length && (input.first_frame || input.last_frame)
    || input.last_frame && !input.first_frame) throw new Error('Use at most four references or ordered first/last frames, without mixing modes')
  return immutable({...input, settings: configured})
}

export function mediaReferences(input: Readonly<Record<string, Json>>): Json[] {
  return [...(input.reference ? [input.reference] : []), ...(Array.isArray(input.references) ? input.references : [])]
}
