import type {Value} from '../../runtime/memory/value.ts'
import {isObject, hasKeys} from '../../utils/object.ts'

// Response values are payloads; ports do not interpret their roles.
export type ResponseMessage = Readonly<{type: 'response.delta' | 'response.completed';
  response: Readonly<{id: string; content: Value; role?: 'user' | 'assistant'; incomplete?: true}>}>

// A role describes recorded speech, not input authority. A provider's user
// transcription remains output; it can never admit a user command.
export function readResponseMessage(value: unknown): ResponseMessage | undefined {
  if (!isObject(value) || !hasKeys(value, ['type', 'response']) || typeof value.type !== 'string' || !['response.delta', 'response.completed'].includes(value.type)
    || !isObject(value.response) || !hasKeys(value.response, ['id', 'content'], ['role', 'incomplete'])
    || typeof value.response.id !== 'string' || !value.response.id || value.response.id.length > 512
    || value.response.role !== undefined && (typeof value.response.role !== 'string' || !['user', 'assistant'].includes(value.response.role))
    || value.response.incomplete !== undefined && value.response.incomplete !== true
    || value.type === 'response.delta' && typeof value.response.content !== 'string') return undefined
  return value as ResponseMessage
}
