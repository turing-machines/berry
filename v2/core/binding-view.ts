import type { BlockAddress } from './address.ts'
import { compareUtf8, isRecord, json, type JsonObject, type JsonValue } from './codec.ts'
import { BerryError, invariant } from './fault.ts'
import type { Binding, BindingView } from './binding.ts'
import type { BindingRecord } from './message.ts'
import type { ToolName } from './block.ts'
import { bindingKey, toolName } from './block.ts'

export type ModelRef = Readonly<{
  provider: string
  model: string
}>

export type LlmConfig = Readonly<{
  model: ModelRef
  params?: JsonValue
}>

export type UserTool = Readonly<{
  name: ToolName
  descriptor: JsonObject
  at: BlockAddress
}>

export type ToolBinding =
  | Readonly<{ kind: 'user'; tool: UserTool }>
  | Readonly<{ kind: 'sys'; name: ToolName }>

export type ToolFault = Readonly<{
  key: string
  code: string
  detail?: JsonValue
}>

export type ToolProjection = Readonly<{
  bindings: readonly ToolBinding[]
  faults: readonly ToolFault[]
}>

export function prefixBindings(view: BindingView): readonly Binding[] {
  return sorted(view, (key) => key.startsWith('prefix/'))
}

export function toolBindings(view: BindingView): readonly ToolBinding[] {
  return projectTools(view).bindings
}

export function projectTools(view: BindingView): ToolProjection {
  const projected: ToolBinding[] = []
  const faults: ToolFault[] = []
  for (const binding of sorted(view, (key) => key.startsWith('tools/'))) {
    try {
      projected.push(validateToolBinding(binding))
    } catch (error) {
      faults.push(Object.freeze({
        key: binding.key,
        code: error instanceof BerryError ? error.fault.code : 'invalid_tool_binding',
        ...(error instanceof BerryError && error.fault.detail !== undefined ? { detail: error.fault.detail } : {}),
      }))
    }
  }
  return Object.freeze({ bindings: Object.freeze(projected), faults: Object.freeze(faults) })
}

export function validateToolBinding(binding: Binding | BindingRecord): ToolBinding {
  const name = toolName(binding.key.slice('tools/'.length))
  if (binding.value === true && binding.at === undefined) {
    invariant(name.startsWith('sys_'), 'invalid_tool_binding', {
      path: '$.value', expected: 'tool descriptor object for a user tool', actual: 'boolean',
    })
    return Object.freeze({ kind: 'sys', name })
  }
  invariant(!name.startsWith('sys_'), 'reserved_tool_name', {
    path: '$.key', expected: 'user ToolName not beginning with sys_',
  })
  invariant(binding.at !== undefined, 'invalid_tool_binding', {
    path: '$.at', expected: 'top-level BlockAddress of the implementation', actual: 'missing',
  })
  invariant(isRecord(binding.value), 'invalid_tool_binding', {
    path: '$.value',
    expected: 'tool descriptor object with description:string and input:JSON Schema',
    actual: valueKind(binding.value),
    repair: 'replace value; keep the implementation BlockAddress in top-level $.at',
    example: {
      description: 'Perform an operation',
      input: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
    },
  })
  invariant(!Object.hasOwn(binding.value, 'name'), 'tool_descriptor_has_name', {
    path: '$.value.name', expected: 'absent; ToolName comes from the tools/<name> BindingKey',
  })
  invariant(!Object.hasOwn(binding.value, 'at'), 'tool_descriptor_has_at', {
    path: '$.value.at', expected: 'absent; put the implementation address in top-level $.at',
  })
  invariant(typeof binding.value.description === 'string', 'invalid_tool_descriptor', {
    path: '$.value.description', expected: 'string', actual: valueKind(binding.value.description),
  })
  invariant(isRecord(binding.value.input), 'invalid_tool_descriptor', {
    path: '$.value.input', expected: 'JSON Schema object', actual: valueKind(binding.value.input),
  })
  validateSchema(binding.value.input)
  return Object.freeze({
    kind: 'user',
    tool: Object.freeze({ name, descriptor: json(binding.value) as JsonObject, at: binding.at }),
  })
}

export function validateKnownBinding(binding: Binding | BindingRecord): void {
  if (binding.value === null) return
  if (binding.key.startsWith('prefix/')) {
    invariant(binding.at !== undefined && binding.value === undefined, 'invalid_prefix_binding')
    return
  }
  if (binding.key.startsWith('tools/')) {
    validateToolBinding(binding)
    return
  }
  if (binding.key === 'window/after') {
    invariant(binding.at !== undefined && binding.value === undefined, 'invalid_window_after')
    return
  }
  if (binding.key === 'llm/config') validateLlmConfig(binding)
}

export function windowAfter(view: BindingView): BlockAddress | undefined {
  const binding = view.get(bindingKey('window/after'))
  if (binding === undefined) return undefined
  invariant(binding.at !== undefined && binding.value === undefined, 'invalid_window_after')
  return binding.at
}

export function llmConfig(view: BindingView): LlmConfig {
  const binding = view.get(bindingKey('llm/config'))
  invariant(binding !== undefined, 'missing_llm_config')
  return validateLlmConfig(binding)
}

function validateLlmConfig(binding: Binding | BindingRecord): LlmConfig {
  invariant(binding.at === undefined && isRecord(binding.value), 'invalid_llm_config')
  const value = binding.value
  invariant(Object.keys(value).every((key) => key === 'model' || key === 'params'), 'invalid_llm_config')
  invariant(isRecord(value.model), 'invalid_model_ref')
  invariant(Object.keys(value.model).every((key) => key === 'provider' || key === 'model'), 'invalid_model_ref')
  invariant(typeof value.model.provider === 'string' && typeof value.model.model === 'string', 'invalid_model_ref')
  return Object.freeze({
    model: Object.freeze({ provider: value.model.provider, model: value.model.model }),
    ...(Object.hasOwn(value, 'params') ? { params: json(value.params) } : {}),
  })
}

function sorted(view: BindingView, include: (key: string) => boolean): Binding[] {
  return [...view.values()].filter((binding) => include(binding.key)).sort((left, right) => compareUtf8(left.key, right.key))
}

function validateSchema(schema: Record<string, unknown>, path = '$'): void {
  if (Object.hasOwn(schema, 'description')) schemaInvariant(typeof schema.description === 'string', `${path}.description`, 'string', schema.description)
  if (Object.hasOwn(schema, 'type')) {
    schemaInvariant(typeof schema.type === 'string' && [
      'null', 'boolean', 'object', 'array', 'number', 'integer', 'string',
    ].includes(schema.type), `${path}.type`, 'valid JSON Schema type', schema.type)
  }
  if (Object.hasOwn(schema, 'required')) {
    schemaInvariant(Array.isArray(schema.required)
      && schema.required.every((key) => typeof key === 'string')
      && new Set(schema.required).size === schema.required.length, `${path}.required`, 'array of unique property names', schema.required)
  }
  if (Object.hasOwn(schema, 'properties')) {
    schemaInvariant(isRecord(schema.properties), `${path}.properties`, 'object of schemas', schema.properties)
    for (const [key, value] of Object.entries(schema.properties)) {
      schemaInvariant(isRecord(value), `${path}.properties.${key}`, 'schema object', value)
      validateSchema(value, `${path}.properties.${key}`)
    }
    if (Array.isArray(schema.required)) {
      schemaInvariant(schema.required.every((key) => typeof key === 'string' && Object.hasOwn(schema.properties!, key)), `${path}.required`, 'names present in properties', schema.required)
    }
  }
  if (Object.hasOwn(schema, 'additionalProperties')) {
    schemaInvariant(typeof schema.additionalProperties === 'boolean' || isRecord(schema.additionalProperties), `${path}.additionalProperties`, 'boolean or schema object', schema.additionalProperties)
    if (isRecord(schema.additionalProperties)) validateSchema(schema.additionalProperties, `${path}.additionalProperties`)
  }
  if (Object.hasOwn(schema, 'items')) {
    schemaInvariant(isRecord(schema.items), `${path}.items`, 'schema object', schema.items)
    validateSchema(schema.items, `${path}.items`)
  }
  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    if (!Object.hasOwn(schema, keyword)) continue
    const variants = schema[keyword]
    schemaInvariant(Array.isArray(variants) && variants.length > 0 && variants.every(isRecord), `${path}.${keyword}`, 'non-empty array of schemas', variants)
    for (const [index, variant] of variants.entries()) validateSchema(variant, `${path}.${keyword}[${index}]`)
  }
}

function schemaInvariant(condition: unknown, path: string, expected: string, actual: unknown): asserts condition {
  invariant(condition, 'invalid_tool_schema', { path, expected, actual: valueKind(actual) })
}

function valueKind(value: unknown): string {
  if (value === undefined) return 'missing'
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}
