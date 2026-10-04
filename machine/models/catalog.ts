import { hasKeys, isObject } from '../../utils/object.ts'
import { compare } from '../../utils/string.ts'
import { UnavailableBinding, UnavailableResource } from '../control/bindings.ts'
import { address, immutable, type Json } from '../memory/value.ts'
import { validateSchema, validateValue, validateInput, type Schema } from '../control/tool-definition.ts'
import type { Binding } from '../control/step.ts'
import type { Generation } from './generation.ts'
import type { Classification } from './classification.ts'
import { validatePort, type PortDefinition } from '../ports/port.ts'
import {supportsToolChoice, type ToolChoiceMode} from './tool-choice.ts'
import {readRequest, requestSchema} from './request.ts'
import type {Tool} from '../control/tool.ts'

type Descriptor = Readonly<{
  connection: string
  version: string
  provider: string
  id: string
  input_modalities: readonly string[]
  output_modalities: readonly string[]
  interaction: 'request' | 'stream'
  settings: Schema
  defaults: Readonly<Record<string, Json>>
  pricing: readonly Readonly<{ quantity: string; unit: string; currency: string; amount: string; min_prompt_tokens?: number }>[] | null
  source: string
  observed_at: string
}>
export type GenerationDescriptor = Descriptor & Readonly<{
  operation: 'generation'
  context_length: number
  tools: boolean
  tool_choice?: readonly ToolChoiceMode[]
  structured_output: boolean
  max_output_tokens: number
  port?: PortDefinition
}>
export type ClassificationDescriptor = Descriptor & Readonly<{
  operation: 'classification'; context_length: number; max_input_tokens?: number
}>
export type ModelDescriptor = GenerationDescriptor | ClassificationDescriptor

export type ModelSelection = Readonly<{
  provider?: string
  id?: string
  select?: Readonly<{
    operation: ModelDescriptor['operation']
    interaction?: ModelDescriptor['interaction']
    input_modalities?: readonly string[]
    output_modalities?: readonly string[]
    supported_parameters?: readonly string[]
    tool_choice?: readonly ToolChoiceMode[]
    context_length?: Readonly<{ minimum: number }>
  }>
  [key: string]: Json
}>

// The implementation pins its resource/account/route scope independently of
// catalog observations. authorize can only check that scope before dispatch.
type Connection = Readonly<{identity: string; authorize?(): Promise<void>}>
export type GenerationConnection = Connection & Readonly<{ descriptor: GenerationDescriptor; generation: Generation }>
export type ClassificationConnection = Connection & Readonly<{ descriptor: ClassificationDescriptor; classification: Classification }>
export type ModelConnection = GenerationConnection | ClassificationConnection

export function modelExecution<T extends ModelDescriptor>(descriptor: T): Omit<T, 'pricing' | 'source' | 'observed_at'> {
  const {pricing: _pricing, source: _source, observed_at: _observed, ...execution} = descriptor
  return execution
}

export function modelBindingVersion(connection: ModelConnection): string {
  return address({model: modelExecution(connection.descriptor), connection: connection.identity})
}
export interface ModelAccounting {
  bind(descriptor: ModelDescriptor, operation: Tool): Tool
}
type Needs = Readonly<{ operation: 'generation'; tools: boolean; structured_output: boolean; tool_choice?: ToolChoiceMode }> | Readonly<{ operation: 'classification' }>
  | Readonly<{operation?: ModelDescriptor['operation']; tools: boolean; structured_output: boolean; tool_choice?: ToolChoiceMode}>

export class ModelCatalog {
  readonly #connections: readonly ModelConnection[]
  readonly #preference: readonly string[]

  constructor(connections: readonly ModelConnection[], preference: readonly string[] = [], accounting?: ModelAccounting) {
    const ids = new Set<string>()
    this.#connections = connections.map(connection => {
      const d = readModelDescriptor(connection.descriptor)
      if (typeof connection.identity !== 'string' || !connection.identity.trim() || connection.identity.length > 512
        || connection.authorize !== undefined && typeof connection.authorize !== 'function') throw new Error('Model connection requires its implementation-owned identity')
      if (ids.has(d.connection)) throw new Error('Duplicate model connection')
      if ((d.operation === 'generation') !== ('generation' in connection)
        || (d.operation === 'classification') !== ('classification' in connection)) throw new Error('Model operation binding mismatch')
      ids.add(d.connection)
      const operation = 'generation' in connection ? connection.generation : connection.classification
      const metered = accounting?.bind(d, operation) ?? operation
      const authorize = connection.authorize?.bind(connection)
      const execute = metered.execute.bind(metered), recover = metered.recover?.bind(metered)
      const configured = Object.freeze({ definition: immutable(operation.definition),
        ...(operation.admission === undefined ? {} : {admission: immutable(operation.admission)}),
        prepare: operation.prepare.bind(operation), execute: async (...args: Parameters<Tool['execute']>) => {
          const call = args[1]
          call.signal.throwIfAborted()
          try {await authorize?.()} catch {
            call.signal.throwIfAborted()
            return {isError: true, content: {error: {type: 'connection_unavailable',
              message: 'The selected model connection could not retain its authorized access. Restore the original access or explicitly prepare a new connection. No model request was dispatched.'}}}
          }
          call.signal.throwIfAborted()
          return execute(...args)
        },
        ...(recover ? {recover: async (...args: Parameters<NonNullable<Tool['recover']>>) => {
          args[1].signal.throwIfAborted()
          try {await authorize?.()} catch {args[1].signal.throwIfAborted(); return undefined}
          args[1].signal.throwIfAborted()
          return recover(...args)
        }} : {}) })
      return Object.freeze({ descriptor: d, identity: connection.identity, ...('generation' in connection
        ? { generation: configured } : { classification: configured }) }) as ModelConnection
    })
    if (new Set(preference).size !== preference.length || preference.some(id => !ids.has(id))) throw new Error('Invalid model preference')
    this.#preference = Object.freeze([...preference])
  }

  get bindings(): readonly Binding[] {
    return this.#connections.map(connection => {
      const operation = 'generation' in connection ? connection.generation : connection.classification
      return { id: connection.descriptor.connection, version: modelBindingVersion(connection),
      ...('port' in connection.descriptor ? { port: connection.descriptor.port } : {}),
      tool: {...operation,
        definition: {...operation.definition, input: requestSchema},
        execute: async (args, call) => {
          const request = await readRequest(args, call.memory)
          validateInput(operation.definition, request)
          return operation.execute(request, call)
        },
        ...(operation.recover ? {recover: async (args, call) => {
          const request = await readRequest(args, call.memory)
          validateInput(operation.definition, request)
          return operation.recover!(request, call)
        }} : {}),
      }}
    })
  }

  describe(connections: ReadonlySet<string>): Readonly<{ models: readonly (ModelDescriptor & {admission?: Json})[]; preference: readonly string[] }> {
    return immutable({
      models: this.#connections.filter(item => connections.has(item.descriptor.connection)).map(item => {
        const d = item.descriptor, operation = 'generation' in item ? item.generation : item.classification
        return {...d, ...(d.operation === 'generation' ? {tool_choice: d.tools ? d.tool_choice ?? ['auto', 'none'] as const : []} : {}),
          ...(operation.admission === undefined ? {} : {admission: operation.admission})}
      })
        .sort((a, b) => compare(a.connection, b.connection)),
      preference: this.#preference.filter(id => connections.has(id)),
    })
  }

  resolve(selection: ModelSelection, needs: Extract<Needs, { operation: 'generation' }>, connections?: ReadonlySet<string>): GenerationConnection & { settings: Readonly<Record<string, Json>> }
  resolve(selection: ModelSelection, needs: Extract<Needs, { operation: 'classification' }>, connections?: ReadonlySet<string>): ClassificationConnection & { settings: Readonly<Record<string, Json>> }
  resolve(selection: ModelSelection, needs: Needs, connections?: ReadonlySet<string>): ModelConnection & { settings: Readonly<Record<string, Json>> }
  resolve(selection: ModelSelection, needs: Needs, connections?: ReadonlySet<string>): ModelConnection & { settings: Readonly<Record<string, Json>> } {
    validateSelection(selection)
    const { provider, id, select, ...overrides } = selection
    const candidates: (ModelConnection & { settings: Readonly<Record<string, Json>> })[] = []
    let denied = false
    const unavailable: Json[] = []
    for (const connection of this.#connections) {
      const d = connection.descriptor
      if (needs.operation !== undefined && d.operation !== needs.operation) continue
      const reasons: string[] = []
      if (provider !== undefined && (d.provider !== provider || d.id !== id)) reasons.push('provider/id do not match')
      if ('tools' in needs && d.operation === 'generation') {
        if (needs.tools && !d.tools) reasons.push('tools are unsupported')
        if (needs.tool_choice && !supportsToolChoice(d.tool_choice, needs.tool_choice)) reasons.push(`tool_choice ${needs.tool_choice} is unsupported`)
        if (needs.structured_output && !d.structured_output) reasons.push('structured output is unsupported')
      }
      if (select) {
        if (select.operation !== d.operation) reasons.push('operation does not match')
        if (select.interaction !== undefined && select.interaction !== d.interaction) reasons.push('interaction does not match')
        if (select.input_modalities?.some(m => !d.input_modalities.includes(m))) reasons.push('input modalities do not match')
        if (select.output_modalities?.some(m => !d.output_modalities.includes(m))) reasons.push('output modalities do not match')
        if (select.supported_parameters?.some(p => p === 'tools' ? d.operation !== 'generation' || !d.tools : !Object.hasOwn(d.settings.properties ?? {}, p))) reasons.push('required parameters are unsupported')
        if (select.tool_choice?.some(mode => d.operation !== 'generation' || !d.tools || !supportsToolChoice(d.tool_choice, mode))) reasons.push('required tool_choice modes are unsupported')
        if (select.context_length && d.context_length < select.context_length.minimum) reasons.push('context capacity is below the required minimum')
      }
      const settings = immutable({ ...d.defaults, ...overrides }) as Readonly<Record<string, Json>>
      try {
        validateValue(settings, d.settings)
        if (d.operation === 'generation') {
          const limit = settings.max_output_tokens
          if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > d.max_output_tokens) reasons.push(`max_output_tokens must be an integer from 1 to ${d.max_output_tokens}`)
        }
      } catch (error) { reasons.push(`settings: ${error instanceof Error ? error.message : 'invalid settings'}`) }
      if (connections && !connections.has(d.connection)) { if (!reasons.length) denied = true; continue }
      if (reasons.length) {
        unavailable.push({provider:d.provider, id:d.id, interaction:d.interaction, input_modalities:d.input_modalities,
          output_modalities:d.output_modalities, context_length:d.context_length, settings:d.settings, defaults:d.defaults,
          ...(d.operation === 'generation' ? {tool_choice: d.tool_choice ?? ['auto', 'none']} : {}), reasons})
      } else candidates.push({ ...connection, settings })
    }
    if (candidates.length === 0) throw new (denied ? UnavailableBinding : UnavailableResource)((denied
      ? 'Matching model connections are outside the supplied permissions'
      : 'No configured model satisfies the selection, settings, and required capabilities')
      + `. Allowed model declarations and mismatches: ${JSON.stringify(unavailable)}. Use provider and id exactly as declared, or select capability requirements; a connection/grant name is not a model id.`)
    const preferred = this.#preference.map(name => candidates.find(c => c.descriptor.connection === name)).find(c => c !== undefined)
    if (candidates.length > 1 && !preferred) throw new UnavailableBinding('Model selection is ambiguous; declare a connection preference')
    return preferred ?? candidates[0]!
  }
}

export function readModelDescriptor(value: unknown): ModelDescriptor {
  const d = immutable(value) as ModelDescriptor
  if (!isObject(d)
    || !['generation', 'classification'].includes(d.operation)
    || Object.keys(d).some(k => !['connection', 'version', 'provider', 'id', 'operation', 'input_modalities',
      'output_modalities', 'interaction', 'context_length', 'settings', 'defaults', 'pricing', 'source', 'observed_at',
      ...(d.operation === 'generation' ? ['tools', 'tool_choice', 'structured_output', 'max_output_tokens', 'port'] : ['max_input_tokens'])].includes(k))
    || ![d.connection, d.version, d.provider, d.id, d.source, d.observed_at].every(s => typeof s === 'string' && s.length > 0)
    || !['request', 'stream'].includes(d.interaction) || !Array.isArray(d.input_modalities) || !Array.isArray(d.output_modalities)
    || !d.input_modalities.length || !d.output_modalities.length
    || ![...d.input_modalities, ...d.output_modalities].every(s => typeof s === 'string' && s.length > 0)) throw new Error('Invalid model descriptor')
  // Current finite text operations require a context window. This is not a
  // universal field imposed on every future model operation (e.g. media IO).
  if ((d.operation === 'generation' || d.operation === 'classification')
    && (!Number.isSafeInteger(d.context_length) || d.context_length < 1)) throw new Error('Invalid model context capacity')
  validateSchema(d.settings)
  if (d.operation === 'generation' && d.tool_choice !== undefined) {
    validateToolChoiceModes(d.tool_choice, !d.tools)
    if (!d.tools && d.tool_choice.length) throw new Error('Tool choice capabilities require tools')
  }
  if (d.settings.type !== 'object' || d.settings.additionalProperties !== false) throw new Error('Settings must reject unknown fields')
  validateValue(d.defaults, d.settings)
  if (d.operation === 'classification' && d.max_input_tokens !== undefined
    && (!Number.isSafeInteger(d.max_input_tokens) || d.max_input_tokens < 1)) throw new Error('Invalid classification input allowance')
  if (d.interaction === 'stream') {
    if (d.operation !== 'generation' || !d.port) throw new Error('Streaming generation requires a declared port')
    validatePort(d.port)
    if (d.port.input || !d.port.output) throw new Error('Generation streaming requires an output-only port')
  } else if ('port' in d) throw new Error('Finite request connections do not declare a stream port')
  if (d.operation === 'generation' && (typeof d.tools !== 'boolean' || typeof d.structured_output !== 'boolean'
    || !Number.isSafeInteger(d.max_output_tokens) || d.max_output_tokens < 1
    || typeof d.defaults.max_output_tokens !== 'number' || !Number.isSafeInteger(d.defaults.max_output_tokens)
    || d.defaults.max_output_tokens < 1 || d.defaults.max_output_tokens > d.max_output_tokens)) throw new Error('Invalid generation capabilities or default allowance')
  if (d.pricing !== null && (!Array.isArray(d.pricing) || d.pricing.some(rate =>
    !rate || typeof rate.amount !== 'string' || !/^\d+(\.\d+)?$/.test(rate.amount)
    || ![rate.quantity, rate.unit, rate.currency].every(s => typeof s === 'string' && s.length > 0)
    || rate.min_prompt_tokens !== undefined && (!Number.isSafeInteger(rate.min_prompt_tokens) || rate.min_prompt_tokens < 1)
    || Object.keys(rate).some(k => !['quantity', 'unit', 'currency', 'amount', 'min_prompt_tokens'].includes(k))))) throw new Error('Invalid model pricing')
  if (d.pricing && new Set(d.pricing.map(rate => JSON.stringify([rate.quantity, rate.unit, rate.currency, rate.min_prompt_tokens ?? 0]))).size !== d.pricing.length) {
    throw new Error('Duplicate model pricing tier')
  }
  return d
}

export const modelSelectionFields = Object.freeze(['operation', 'interaction', 'input_modalities', 'output_modalities', 'supported_parameters', 'tool_choice', 'context_length'])
export const modelOperations = Object.freeze(['generation', 'classification'])
export const modelInteractions = Object.freeze(['request', 'stream'])

export function validateSelection(value: ModelSelection): void {
  if (!isObject(value)) throw new Error('Invalid model selection')
  if (Object.hasOwn(value, 'settings')) throw new Error('model.settings is not a parameter container. Model parameters belong directly alongside select or provider/id. Do not nest them under settings.')
  if (value.select !== undefined) {
    const s = value.select
    if (value.id !== undefined || value.provider !== undefined) throw new Error('Use explicit provider and id, or select requirements, not both')
    if (!isObject(s)) throw new Error('model.select: expected an object of requirements')
    const fields = modelSelectionFields
    const unsupported = Object.keys(s).find(key => !fields.includes(key))
    if (unsupported !== undefined) throw new Error(`model.select.${unsupported}: unsupported requirement; expected one of: ${fields.join(', ')}. `
      + 'Only settings declared by the model catalog belong alongside select, not inside it. Catalog metadata is not a model setting.')
    const operations = modelOperations
    if (!operations.includes(s.operation)) throw new Error(`model.select.operation: expected one of: ${operations.join(', ')}`)
    if (s.interaction !== undefined && !modelInteractions.includes(s.interaction)) throw new Error('Invalid interaction requirement')
    if (s.tool_choice !== undefined) {
      validateToolChoiceModes(s.tool_choice)
      if (s.operation !== 'generation') throw new Error('Tool choice requires generation')
    }
    for (const list of [s.input_modalities, s.output_modalities, s.supported_parameters]) {
      if (list !== undefined && (!Array.isArray(list) || list.some(v => typeof v !== 'string'))) throw new Error('Invalid model requirement')
    }
    if (s.context_length !== undefined && (!s.context_length || !hasKeys(s.context_length, ['minimum'])
      || !Number.isSafeInteger(s.context_length.minimum) || s.context_length.minimum < 1)) throw new Error('Invalid context requirement')
  } else if (typeof value.provider !== 'string' || !value.provider || typeof value.id !== 'string' || !value.id) {
    throw new Error('Model requires provider and id, or select requirements')
  }
}

function validateToolChoiceModes(value: unknown, empty = false): asserts value is readonly ToolChoiceMode[] {
  if (!Array.isArray(value) || !empty && !value.length || value.some(mode => !['auto', 'none', 'allowed_tools'].includes(mode))
    || new Set(value).size !== value.length) throw new Error('Invalid tool_choice capabilities')
}
