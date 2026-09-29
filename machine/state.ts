import type { State } from './history/state.ts'
import type { Binding } from './control/step.ts'
import { address, type Json } from './memory/value.ts'

// The host, not tool arguments, selects the shared namespace.
export function stateTools(state: Pick<State, 'get' | 'set' | 'maxBytes'>, namespace: string): readonly Binding[] {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(namespace)) throw new Error('Invalid state namespace')
  const version = address({implementation: 'state-v1', namespace, maxBytes: state.maxBytes})
  return [false, true].map(write => {
    const name = write ? 'set_state' : 'get_state'
    return {id: name, version, tool: {
      definition: {name, description: write
        ? `Set shared persistent state using the version from get_state (0 creates a key). Each value is limited to ${state.maxBytes} canonical UTF-8 JSON bytes. Store bounded records; keep large media in durable files and retain references. On conflict, read again and decide; never overwrite blindly.`
        : 'Read a key in the granted shared persistent state. Returns version and value; version 0 means the key does not exist.',
      input: {type: 'object', properties: {key: {type: 'string'}, ...(write ? {
        version: {type: 'integer', minimum: 0}, value: {description: `At most ${state.maxBytes} canonical UTF-8 JSON bytes, including nested data. An ever-growing collection or inline media can exceed this bound; use bounded records and durable file references.`},
      } : {})}, required: write ? ['key', 'version', 'value'] : ['key'], additionalProperties: false},
      output: {type: 'object', properties: {version: {type: 'integer', minimum: 0}, value: {}}, required: ['version', 'value'], additionalProperties: false}},
      async execute(input: unknown, call: {signal: AbortSignal}) {
        const args = input as {key: string; version: number; value: Json}
        call.signal.throwIfAborted()
        try { return {isError: false, content: write ? await state.set(namespace, args.key, args.version, args.value, call.signal) : await state.get(namespace, args.key)} }
        catch (error) { return {isError: true, content: error instanceof Error ? error.message : 'State operation failed'} }
      },
    }}
  })
}
