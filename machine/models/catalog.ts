import { address, immutable, type Json } from '../history/value.ts'
import { validateSchema, validateValue, type Schema } from '../control/tool-definition.ts'
import type { Binding } from '../control/step.ts'
import type { Generation } from './generation.ts'

export type ModelDescriptor = Readonly<{
  connection: string
  version: string
  provider: string
  id: string
  operation: 'generation'
  input_modalities: readonly string[]
  output_modalities: readonly string[]
  interaction: 'request'
  tools: boolean
  structured_output: boolean
  context_length: number
  max_output_tokens: number
  settings: Schema
  defaults: Readonly<Record<string, Json>>
  pricing: readonly Readonly<{ quantity: string; unit: string; currency: string; amount: string }>[] | null
  source: string
  observed_at: string
}>

export type ModelSelection = Readonly<{
  provider?: string
  id?: string
  select?: Readonly<{
    operation: 'generation'
    input_modalities?: readonly string[]
    output_modalities?: readonly string[]
    supported_parameters?: readonly string[]
    context_length?: Readonly<{ minimum: number }>
  }>
  [key: string]: Json
}>

export type ModelConnection = Readonly<{ descriptor: ModelDescriptor; generation: Generation }>

export class ModelCatalog {
  readonly #connections: readonly ModelConnection[]
  readonly #preference: readonly string[]

  constructor(connections: readonly ModelConnection[], preference: readonly string[] = []) {
    const ids = new Set<string>()
    this.#connections = connections.map(({ descriptor, generation }) => {
      const d = readModelDescriptor(descriptor)
      if (ids.has(d.connection)) throw new Error('Duplicate model connection')
      ids.add(d.connection)
      return Object.freeze({ descriptor: d, generation })
    })
    if (new Set(preference).size !== preference.length || preference.some(id => !ids.has(id))) throw new Error('Invalid model preference')
    this.#preference = Object.freeze([...preference])
  }

  get bindings(): readonly Binding[] {
    return this.#connections.map(({ descriptor, generation }) => ({ id: descriptor.connection, version: address(descriptor), tool: generation }))
  }

  resolve(selection: ModelSelection, needs: Readonly<{ tools: boolean; structured_output: boolean }>) {
    validateSelection(selection)
    const { provider, id, select, ...overrides } = selection
    const candidates = this.#connections.flatMap(connection => {
      const d = connection.descriptor
      if (provider !== undefined && (d.provider !== provider || d.id !== id)) return []
      if (needs.tools && !d.tools || needs.structured_output && !d.structured_output) return []
      if (select && (select.operation !== d.operation
        || select.input_modalities?.some(m => !d.input_modalities.includes(m))
        || select.output_modalities?.some(m => !d.output_modalities.includes(m))
        || select.supported_parameters?.some(p => p === 'tools' ? !d.tools : !Object.hasOwn(d.settings.properties ?? {}, p))
        || (select.context_length && d.context_length < select.context_length.minimum))) return []
      const settings = immutable({ ...d.defaults, ...overrides }) as Readonly<Record<string, Json>>
      try {
        validateValue(settings, d.settings)
        const limit = settings.max_output_tokens
        if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > d.max_output_tokens) return []
      } catch { return [] }
      return [{ ...connection, settings }]
    })
    if (candidates.length === 0) throw new Error('No configured model satisfies the selection, settings, and required capabilities')
    const preferred = this.#preference.map(name => candidates.find(c => c.descriptor.connection === name)).find(c => c !== undefined)
    if (candidates.length > 1 && !preferred) throw new Error('Model selection is ambiguous; declare a connection preference')
    return preferred ?? candidates[0]!
  }
}

export function readModelDescriptor(value: unknown): ModelDescriptor {
  const d = immutable(value) as ModelDescriptor
  if (!d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).some(k => !['connection', 'version', 'provider', 'id', 'operation', 'input_modalities',
      'output_modalities', 'interaction', 'tools', 'structured_output', 'context_length', 'max_output_tokens',
      'settings', 'defaults', 'pricing', 'source', 'observed_at'].includes(k))
    || ![d.connection, d.version, d.provider, d.id, d.source, d.observed_at].every(s => typeof s === 'string' && s.length > 0)
    || d.operation !== 'generation' || d.interaction !== 'request'
    || !Array.isArray(d.input_modalities) || !Array.isArray(d.output_modalities)
    || !d.input_modalities.length || !d.output_modalities.length
    || ![...d.input_modalities, ...d.output_modalities].every(s => typeof s === 'string' && s.length > 0)
    || typeof d.tools !== 'boolean' || typeof d.structured_output !== 'boolean'
    || !Number.isSafeInteger(d.context_length) || d.context_length < 1
    || !Number.isSafeInteger(d.max_output_tokens) || d.max_output_tokens < 1) throw new Error('Invalid model descriptor')
  validateSchema(d.settings)
  if (d.settings.type !== 'object' || d.settings.additionalProperties !== false) throw new Error('Settings must reject unknown fields')
  validateValue(d.defaults, d.settings)
  if (typeof d.defaults.max_output_tokens !== 'number' || !Number.isSafeInteger(d.defaults.max_output_tokens)
    || d.defaults.max_output_tokens < 1 || d.defaults.max_output_tokens > d.max_output_tokens) throw new Error('Invalid default output allowance')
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
    if (value.id !== undefined || value.provider !== undefined || !s || s.operation !== 'generation'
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
