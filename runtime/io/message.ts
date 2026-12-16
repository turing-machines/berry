import type {Value} from '../memory/value.ts'
import type {Content} from '../memory/content.ts'

export type Message = Readonly<{done: false; value: Value} | {done: true; value?: never}>

export function portMessage(content: Content | null): Message {
  return Object.freeze(content ? {done: false, value: content.value} : {done: true})
}

export const messageSchema = {oneOf: [
  {type: 'object', properties: {done: {const: true}}, required: ['done'], additionalProperties: false},
  {type: 'object', properties: {done: {const: false}, value: {}}, required: ['done', 'value'], additionalProperties: false},
]} as const
