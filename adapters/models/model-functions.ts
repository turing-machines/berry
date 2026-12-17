import {GenerationResponseError} from './generation-response-error.ts'
import type {Operation, Schema} from '../../runtime/linking/contract.ts'
import {readObjectEnvelope} from '../../utils/json-text.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {toolResponse, unavailableTool, type ToolCall, type ToolResult} from '../../runtime/models/tool-result.ts'
import {envelopeSchema, mapSchema} from '../../utils/json-schema.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// Text transports already frame one result per tool call. Keep metadata on
// the first line and preserve the original body, including indentation and
// quotes, instead of escaping it once here and again in the request.
export function toolResponseText(result: ToolResult): string {
  const response = toolResponse(result)
  if (response.status === 'completed' && !response.partial && isObject(response.value)
    && typeof response.value.content === 'string') {
    const {content, ...value} = response.value
    return JSON.stringify({status: response.status, value}) + '\ncontent\n' + content
  }
  return JSON.stringify(response)
}

type Declaration = Readonly<{binding: string; description: string; parameters: Schema; strict?: true; output: Schema; wrapped: boolean}>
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
export class ModelFunctions {
  readonly declarations: ReadonlyMap<string, Declaration>
  readonly #byBinding: ReadonlyMap<string, Readonly<{name: string; wrapped: boolean}>>

  constructor(tools: readonly Operation[], strictParameters?: (schema: Schema) => Schema | undefined) {
    const ids = new Set(tools.map(tool => tool.id))
    if (ids.size !== tools.length) throw new Error('Duplicate tool binding')
    const declarations = new Map<string, Declaration>()
    const byBinding = new Map<string, Readonly<{name: string; wrapped: boolean}>>()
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
      // Providers require an object argument. Only a non-object root needs
      // an envelope, including a schema that admits both objects and scalars.
      const wrapped = tool.input.type !== 'object'
      // The model can also pass a binding as data to another operation. Its
      // literal ID remains visible even if the provider qualifies a portable name.
      const description = name === tool.id ? tool.description
        : [`Local binding ID: ${JSON.stringify(tool.id)}.`, tool.description].filter(Boolean).join(' ')
      const parameters = wireSchema(wrapped ? envelopeSchema(tool.input, 'input') : tool.input)
      const strict = strictParameters?.(parameters)
      declarations.set(name, {binding: tool.id, description, parameters: strict ?? parameters,
        ...(strict && {strict: true}), output: tool.output, wrapped})
      byBinding.set(tool.id, {name, wrapped})
    }
    this.declarations = declarations
    this.#byBinding = byBinding
  }

  // The provider owns native IDs. In a portable prefix, one position
  // identifies both the proposed call and its corresponding result.
  portable({content, calls}: {content: Value; calls: readonly ToolCall[]}, turn: number) {
    const text = typeof content === 'string' ? content : content === null ? '' : JSON.stringify(content)
    const wireCalls = []
    for (const [index, call] of calls.entries()) {
      const target = this.#byBinding.get(call.binding)
      if (!target) {
        const proposals = calls.map(({id, ...proposal}) => proposal)
        return {text: JSON.stringify({...(text && {content: text}), calls: proposals})}
      }
      const args = 'inputError' in call ? {} : target.wrapped || !isObject(call.input) ? {input: call.input} : call.input
      wireCalls.push({id: `call_p${turn}_${index}`, name: target.name, arguments: args})
    }
    return {text, wireCalls}
  }

  proposal(id: string, name: unknown, readArguments: (strict?: Schema) => unknown, bytes: number): ToolCall {
    if (typeof name !== 'string' || !name) throw new GenerationResponseError('incomplete_tool_call')
    const tool = this.declarations.get(name)
    if (!tool) return {id, binding: name, inputError: unavailableTool}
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
}
