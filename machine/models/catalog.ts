import { address, immutable, type Json } from '../history/value.ts'
import { validateSchema, validateValue, type Schema } from '../control/tool-definition.ts'
import type { Binding } from '../control/step.ts'
import type { Generation } from './generation.ts'
import type { Classification } from './classification.ts'

type Descriptor = Readonly<{
  connection: string
  version: string
  provider: string
  id: string
  input_modalities: readonly string[]
  output_modalities: readonly string[]
  interaction: 'request'
  context_length: number
  settings: Schema
  defaults: Readonly<Record<string, Json>>
  pricing: readonly Readonly<{ quantity: string; unit: string; currency: string; amount: string }>[] | null
  source: string
  observed_at: string
}>
export type GenerationDescriptor = Descriptor & Readonly<{
  operation: 'generation'
  tools: boolean
  structured_output: boolean
  max_output_tokens: number
}>
export type ClassificationDescriptor = Descriptor & Readonly<{ operation: 'classification' }>
export type ModelDescriptor = GenerationDescriptor | ClassificationDescriptor

export type ModelSelection = Readonly<{
  provider?: string
  id?: string
  select?: Readonly<{
    operation: ModelDescriptor['operation']
    input_modalities?: readonly string[]
    output_modalities?: readonly string[]
    supported_parameters?: readonly string[]
    context_length?: Readonly<{ minimum: number }>
  }>
  [key: string]: Json
}>

export type GenerationConnection = Readonly<{ descriptor: GenerationDescriptor; generation: Generation }>
export type ClassificationConnection = Readonly<{ descriptor: ClassificationDescriptor; classification: Classification }>
export type ModelConnection = GenerationConnection | ClassificationConnection
type Needs = Readonly<{ operation: 'generation'; tools: boolean; structured_output: boolean }> | Readonly<{ operation: 'classification' }>

export class ModelCatalog {
  readonly #connections: readonly ModelConnection[]
  readonly #preference: readonly string[]

  constructor(connections: readonly ModelConnection[], preference: readonly string[] = []) {
    const ids = new Set<string>()
    this.#connections = connections.map(connection => {
      const d = readModelDescriptor(connection.descriptor)
      if (ids.has(d.connection)) throw new Error('Duplicate model connection')
      if ((d.operation === 'generation') !== ('generation' in connection)
        || (d.operation === 'classification') !== ('classification' in connection)) throw new Error('Model operation binding mismatch')
      ids.add(d.connection)
      return Object.freeze({ ...connection, descriptor: d }) as ModelConnection
    })
    if (new Set(preference).size !== preference.length || preference.some(id => !ids.has(id))) throw new Error('Invalid model preference')
    this.#preference = Object.freeze([...preference])
  }

  get bindings(): readonly Binding[] {
    return this.#connections.map(connection => ({ id: connection.descriptor.connection, version: address(connection.descriptor),
      tool: 'generation' in connection ? connection.generation : connection.classification }))
  }

  resolve(selection: ModelSelection, needs: Extract<Needs, { operation: 'generation' }>): GenerationConnection & { settings: Readonly<Record<string, Json>> }
  resolve(selection: ModelSelection, needs: Extract<Needs, { operation: 'classification' }>): ClassificationConnection & { settings: Readonly<Record<string, Json>> }
  resolve(selection: ModelSelection, needs: Needs): ModelConnection & { settings: Readonly<Record<string, Json>> } {
    validateSelection(selection)
    const { provider, id, select, ...overrides } = selection
    const candidates: (ModelConnection & { settings: Readonly<Record<string, Json>> })[] = []
    for (const connection of this.#connections) {
      const d = connection.descriptor
      if (d.operation !== needs.operation || provider !== undefined && (d.provider !== provider || d.id !== id)) continue
      if (needs.operation === 'generation' && d.operation === 'generation'
        && (needs.tools && !d.tools || needs.structured_output && !d.structured_output)) continue
      if (select && (select.operation !== d.operation
        || select.input_modalities?.some(m => !d.input_modalities.includes(m))
        || select.output_modalities?.some(m => !d.output_modalities.includes(m))
        || select.supported_parameters?.some(p => p === 'tools' ? d.operation !== 'generation' || !d.tools : !Object.hasOwn(d.settings.properties ?? {}, p))
        || (select.context_length && d.context_length < select.context_length.minimum))) continue
      const settings = immutable({ ...d.defaults, ...overrides }) as Readonly<Record<string, Json>>
      try {
        validateValue(settings, d.settings)
        if (d.operation === 'generation') {
          const limit = settings.max_output_tokens
          if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > d.max_output_tokens) continue
        }
      } catch { continue }
      candidates.push({ ...connection, settings })
    }
    if (candidates.length === 0) throw new Error('No configured model satisfies the selection, settings, and required capabilities')
    const preferred = this.#preference.map(name => candidates.find(c => c.descriptor.connection === name)).find(c => c !== undefined)
    if (candidates.length > 1 && !preferred) throw new Error('Model selection is ambiguous; declare a connection preference')
    return preferred ?? candidates[0]!
  }
}

export function readModelDescriptor(value: unknown): ModelDescriptor {
  const d = immutable(value) as ModelDescriptor
  if (!d || typeof d !== 'object' || Array.isArray(d)
    || !['generation', 'classification'].includes(d.operation)
    || Object.keys(d).some(k => !['connection', 'version', 'provider', 'id', 'operation', 'input_modalities',
      'output_modalities', 'interaction', 'context_length', 'settings', 'defaults', 'pricing', 'source', 'observed_at',
      ...(d.operation === 'generation' ? ['tools', 'structured_output', 'max_output_tokens'] : [])].includes(k))
    || ![d.connection, d.version, d.provider, d.id, d.source, d.observed_at].every(s => typeof s === 'string' && s.length > 0)
    || d.interaction !== 'request' || !Array.isArray(d.input_modalities) || !Array.isArray(d.output_modalities)
    || !d.input_modalities.length || !d.output_modalities.length
    || ![...d.input_modalities, ...d.output_modalities].every(s => typeof s === 'string' && s.length > 0)
    || !Number.isSafeInteger(d.context_length) || d.context_length < 1) throw new Error('Invalid model descriptor')
  validateSchema(d.settings)
  if (d.settings.type !== 'object' || d.settings.additionalProperties !== false) throw new Error('Settings must reject unknown fields')
  validateValue(d.defaults, d.settings)
  if (d.operation === 'generation' && (typeof d.tools !== 'boolean' || typeof d.structured_output !== 'boolean'
    || !Number.isSafeInteger(d.max_output_tokens) || d.max_output_tokens < 1
    || typeof d.defaults.max_output_tokens !== 'number' || !Number.isSafeInteger(d.defaults.max_output_tokens)
    || d.defaults.max_output_tokens < 1 || d.defaults.max_output_tokens > d.max_output_tokens)) throw new Error('Invalid generation capabilities or default allowance')
  if (d.pricing !== null && (!Array.isArray(d.pricing) || d.pricing.some(rate =>
    !rate || typeof rate.amount !== 'string' || !/^\d+(\.\d+)?$/.test(rate.amount)
    || ![rate.quantity, rate.unit, rate.currency].every(s => typeof s === 'string' && s.length > 0)
    || Object.keys(rate).some(k => !['quantity', 'unit', 'currency', 'amount'].includes(k))))) throw new Error('Invalid model pricing')
  return d
}

export function validateSelection(value: ModelSelection): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid model selection')
  if (value.select !== undefined) {
    const s = value.select
    if (value.id !== undefined || value.provider !== undefined || !s || !['generation', 'classification'].includes(s.operation)
      || Object.keys(s).some(k => !['operation', 'input_modalities', 'output_modalities', 'supported_parameters', 'context_length'].includes(k))) {
      throw new Error('Use explicit provider and id, or select requirements')
    }
    for (const list of [s.input_modalities, s.output_modalities, s.supported_parameters]) {
      if (list !== undefined && (!Array.isArray(list) || list.some(v => typeof v !== 'string'))) throw new Error('Invalid model requirement')
    }
    if (s.context_length !== undefined && (!s.context_length || Object.keys(s.context_length).join() !== 'minimum'
      || !Number.isSafeInteger(s.context_length.minimum) || s.context_length.minimum < 1)) throw new Error('Invalid context requirement')
  } else if (typeof value.provider !== 'string' || !value.provider || typeof value.id !== 'string' || !value.id) {
    throw new Error('Model requires provider and id, or select requirements')
  }
}
