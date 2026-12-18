import {GenerationResponseError} from './generation-response-error.ts'
import type {Operation, Schema} from '../../runtime/linking/contract.ts'
import {readObjectEnvelope} from '../../utils/json-text.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {toolResponse, unavailableTool, type ToolCall, type ToolResult} from '../../runtime/models/tool-result.ts'
import {envelopeSchema, mapSchema} from '../../utils/json-schema.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

function isListEntry(item: Value): item is Readonly<{name: string; type: 'directory' | 'file' | 'symlink' | 'special'; bytes?: number}> {
  return isObject(item) && typeof item.name === 'string' && !item.name.includes('\n')
    && (item.type === 'directory' || item.type === 'file' || item.type === 'symlink' || item.type === 'special')
    && (item.bytes === undefined || typeof item.bytes === 'number')
}

function isSearchMatch(item: Value): item is Readonly<{path: string; line?: number; text?: string}> {
  return isObject(item) && typeof item.path === 'string' && !item.path.includes('\n')
    && (item.line === undefined || typeof item.line === 'number')
    && (item.text === undefined || typeof item.text === 'string' && !item.text.includes('\n'))
}

// Text transports already frame one result per tool call. Keep metadata on
// the first line and preserve raw bodies (content, stdout/stderr, listings,
// search matches) instead of double-escaping them through nested JSON.
export function toolResponseText(result: ToolResult): string {
  const response = toolResponse(result)
  if (response.status !== 'completed' || response.partial || !isObject(response.value)) return JSON.stringify(response)
  const raw = response.value
  if (typeof raw.content === 'string') {
    const {content, ...value} = raw
    return JSON.stringify({status: response.status, value}) + '\ncontent\n' + content
  }
  if (typeof raw.stdout === 'string' && typeof raw.stderr === 'string') {
    const {stdout, stderr, ...rest} = raw
    const value: Record<string, Value> = {}
    for (const [key, item] of Object.entries(rest)) {
      if (key === 'signal' && item === null) continue
      if ((key === 'timedOut' || key === 'truncated' || key === 'more') && item === false) continue
      value[key] = item
    }
    if (!stdout && !stderr) return JSON.stringify({status: response.status, value})
    if (stdout && !stderr) return JSON.stringify({status: response.status, value}) + '\nstdout\n' + stdout
    if (!stdout && stderr) return JSON.stringify({status: response.status, value}) + '\nstderr\n' + stderr
    return JSON.stringify({status: response.status, value: {...value, stdoutChars: stdout.length}})
      + '\nstdout\n' + stdout + '\nstderr\n' + stderr
  }
  if (typeof raw.path === 'string' && Array.isArray(raw.entries) && 'next' in raw && raw.entries.every(isListEntry)) {
    const {entries, next, ...rest} = raw
    const value: Record<string, Value> = {...rest, ...(next !== null && {next})}
    if (!entries.length) return JSON.stringify({status: response.status, value: {...value, entries: []}})
    const lines = entries.map(entry => entry.type === 'directory' ? entry.name + '/'
      : entry.type === 'symlink' ? entry.name + '@'
      : entry.type === 'special' ? entry.name + '?'
      : entry.bytes !== undefined ? `${entry.name} (${entry.bytes}B)` : entry.name)
    return JSON.stringify({status: response.status, value}) + '\nentries\n' + lines.join('\n')
  }
  if (Array.isArray(raw.matches) && typeof raw.skipped === 'number' && 'next' in raw && raw.matches.every(isSearchMatch)) {
    const {matches, skipped, next, ...rest} = raw
    const value: Record<string, Value> = {...rest, ...(skipped > 0 && {skipped}), ...(next !== null && {next})}
    if (!matches.length) return JSON.stringify({status: response.status, value: {...value, matches: []}})
    const lines = matches.map(hit => hit.line !== undefined ? `${hit.path}:${hit.line}:${hit.text ?? ''}` : hit.path)
    return JSON.stringify({status: response.status, value}) + '\nmatches\n' + lines.join('\n')
  }
  return JSON.stringify(response)
}

type Declaration = Readonly<{binding: string; description: string; parameters: Schema; strict?: true; custom?: true; deferred?: true; output: Schema; wrapped: boolean}>
export type ModelFunctionOptions<Custom extends boolean = false> = Readonly<{
  strictParameters?: (schema: Schema) => Schema | undefined
  customText?: Custom
  deferredTools?: readonly string[]
  deferTools?: boolean
}>
type FunctionWireCall = Readonly<{id: string; name: string; custom?: false; deferred?: true; arguments: Value}>
type CustomWireCall = Readonly<{id: string; name: string; custom: true; deferred?: true; input: string}>
type PortableCall<Custom extends boolean> = Custom extends true ? FunctionWireCall | CustomWireCall : FunctionWireCall
const portable = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
// Strip annotations and redundant limits only at schema nodes. Property names
// and literal values are application data.
function wireSchema(schema: Schema) {
  return mapSchema(schema, node => {
    delete node.$schema
    delete node.title
    if (node.maximum === Number.MAX_SAFE_INTEGER) delete node.maximum
    if (node.minimum === Number.MIN_SAFE_INTEGER) delete node.minimum
    if (node.pattern === '^[^\\u0000]*$' || node.pattern === '^[^\\u0000]+$') delete node.pattern
  }) as Schema
}

// A generation offers exactly one provider function per local binding. Reserve
// exact names first so a dotted name can never shadow an actual underscore name.
export class ModelFunctions<Custom extends boolean = false> {
  readonly declarations: ReadonlyMap<string, Declaration>
  readonly hasDeferred: boolean
  readonly #byBinding: ReadonlyMap<string, Readonly<{name: string; wrapped: boolean; custom: boolean; deferred: boolean}>>

  constructor(tools: readonly Operation[], options?: ModelFunctionOptions<Custom>) {
    const ids = new Set(tools.map(tool => tool.id))
    if (ids.size !== tools.length) throw new Error('Duplicate tool binding')
    const deferredIds = new Set(options?.deferredTools ?? [])
    if (deferredIds.size !== (options?.deferredTools?.length ?? 0)) throw new Error('Duplicate deferred tool binding')
    for (const id of deferredIds) if (!ids.has(id)) throw new Error('Unknown deferred tool binding: ' + id)
    const declarations = new Map<string, Declaration>()
    const byBinding = new Map<string, Readonly<{name: string; wrapped: boolean; custom: boolean; deferred: boolean}>>()
    let hasDeferred = false
    for (const tool of tools) {
      let name = tool.id
      if (!portable.test(name)) {
        const stem = name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^(?=[0-9-])/, '_').slice(0, 64)
        name = stem
        for (let n = 2; ids.has(name) || declarations.has(name); n++) {
          const suffix = '_' + n
          name = stem.slice(0, 64 - suffix.length) + suffix
        }
      }
      // When the provider supports unconstrained text tools, project pure string
      // operations natively instead of wrapping them inside a JSON envelope.
      const custom = Boolean(options?.customText && tool.input.type === 'string'
        && !('enum' in tool.input) && !('const' in tool.input))
      const deferred = Boolean(options?.deferTools && deferredIds.has(tool.id))
      if (deferred) hasDeferred = true
      // Other providers require an object argument. Only a non-object root needs
      // an envelope, including a schema that admits both objects and scalars.
      const wrapped = !custom && tool.input.type !== 'object'
      // The model can also pass a binding as data to another operation. Its
      // literal ID remains visible even if the provider qualifies a portable name.
      const inputDescription = custom && typeof tool.input.description === 'string' ? tool.input.description : ''
      const description = [
        ...(name === tool.id ? [] : [`Local binding ID: ${JSON.stringify(tool.id)}.`]),
        ...(tool.description ? [tool.description] : []),
        ...(inputDescription && !tool.description.includes(inputDescription) ? [inputDescription] : []),
      ].join(' ')
      if (custom) {
        declarations.set(name, {binding: tool.id, description, parameters: wireSchema(tool.input),
          custom: true, ...(deferred && {deferred: true}), output: tool.output, wrapped: false})
        byBinding.set(tool.id, {name, wrapped: false, custom: true, deferred})
      } else {
        const parameters = wireSchema(wrapped ? envelopeSchema(tool.input, 'input') : tool.input)
        const strict = options?.strictParameters?.(parameters)
        declarations.set(name, {binding: tool.id, description, parameters: strict ?? parameters,
          ...(strict && {strict: true}), ...(deferred && {deferred: true}), output: tool.output, wrapped})
        byBinding.set(tool.id, {name, wrapped, custom: false, deferred})
      }
    }
    this.declarations = declarations
    this.hasDeferred = hasDeferred
    this.#byBinding = byBinding
  }

  // The provider owns native IDs. In a portable prefix, one position
  // identifies both the proposed call and its corresponding result.
  portable({content, calls}: {content: Value; calls: readonly ToolCall[]}, turn: number): Readonly<{text: string; wireCalls?: readonly PortableCall<Custom>[]}> {
    const text = typeof content === 'string' ? content : content === null ? '' : JSON.stringify(content)
    const wireCalls: (FunctionWireCall | CustomWireCall)[] = []
    for (const [index, call] of calls.entries()) {
      const target = this.#byBinding.get(call.binding)
      if (!target) {
        const proposals = calls.map(({id, ...proposal}) => proposal)
        return {text: JSON.stringify({...(text && {content: text}), calls: proposals})}
      }
      const id = `call_p${turn}_${index}`
      if (target.custom) {
        const input = 'inputError' in call ? '' : typeof call.input === 'string' ? call.input : JSON.stringify(call.input)
        wireCalls.push({id, name: target.name, custom: true, ...(target.deferred && {deferred: true}), input})
      } else {
        const args = 'inputError' in call ? {} : target.wrapped || !isObject(call.input) ? {input: call.input} : call.input
        wireCalls.push({id, name: target.name, ...(target.deferred && {deferred: true}), arguments: args})
      }
    }
    return {text, wireCalls: wireCalls as readonly PortableCall<Custom>[]}
  }

  proposal(id: string, name: unknown, readArguments: (strict?: Schema) => unknown, bytes: number): ToolCall {
    if (typeof name !== 'string' || !name) throw new GenerationResponseError('incomplete_tool_call')
    const tool = this.declarations.get(name)
    if (!tool) return {id, binding: name, inputError: unavailableTool}
    if (tool.custom) return {id, binding: tool.binding, inputError: 'Expected a freeform text tool call.'}
    // An identifiable proposal can receive correction feedback even when its
    // argument document cannot be decoded. Never fabricate executable input.
    let args: Record<string, unknown> | undefined
    try {args = readObjectEnvelope(readArguments(tool.strict ? tool.parameters : undefined))}
    catch {return {id, binding: tool.binding, inputError: 'Function arguments must be valid JSON with unique object members.'}}
    // Decode the provider's argument envelope only. Retain the proposed operands
    // verbatim so replay and correction see the original model message.
    if (!args || tool.wrapped && !hasKeys(args, ['input'])) return {id, binding: tool.binding,
      inputError: tool.wrapped ? 'Expected a JSON object with a single input member.' : 'Expected a JSON object.'}
    return {id, binding: tool.binding, input: capture(tool.wrapped ? args.input : args, bytes)}
  }

  customProposal(id: string, name: unknown, input: string, bytes: number): ToolCall {
    if (typeof name !== 'string' || !name) throw new GenerationResponseError('incomplete_tool_call')
    const tool = this.declarations.get(name)
    if (!tool) return {id, binding: name, inputError: unavailableTool}
    if (!tool.custom) return {id, binding: tool.binding, inputError: 'Expected a JSON function call.'}
    return {id, binding: tool.binding, input: capture(input, bytes)}
  }
}
