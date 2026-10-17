import { hasKeys, isObject } from '../../utils/object.ts'
import { compare } from '../../utils/string.ts'
import { UnavailableBinding, UnavailableResource } from '../control/bindings.ts'
import { immutable, type Json } from '../memory/value.ts'
import { validateValue, validateInput } from '../control/tool-definition.ts'
import type { Binding } from '../control/step.ts'
import type { Generation } from './generation.ts'
import type { Classification } from './classification.ts'
import type {Transcription, TranscriptionInput} from './transcription.ts'
import type {Embedding, EmbeddingInput} from './embedding.ts'
import {supportsToolChoice, type ToolChoiceMode} from './tool-choice.ts'
import {readRequest, requestSchema} from './request.ts'
import type {Tool} from '../control/tool.ts'
import {ModelConstraintError} from './constraints.ts'
import {type ModelDescriptor, type GenerationDescriptor, type ClassificationDescriptor, type TranscriptionDescriptor, type ModelSessionDescriptor, type EmbeddingDescriptor, type MediaGenerationDescriptor, validateToolChoiceModes} from './descriptor.ts'
import {GenerationResource, ClassificationResource, TranscriptionResource, ModelSessionResource, EmbeddingResource, MediaGenerationResource, isModelOperationResource, modelBindingVersion, type ModelOperationResource} from './resource.ts'
import type {ModelSessionInput} from './session.ts'
import {modelSessionOperation} from './session-operation.ts'
import {retryableModelResult} from './error.ts'
import type {ModelAccounting} from './accounting.ts'
import type {AudioAttachments} from '../audio-attachment.ts'
export type {ModelAccounting} from './accounting.ts'

export type ModelSelection = Readonly<{
  provider?: string
  id?: string
  select?: Readonly<{
    operation: ModelDescriptor['operation']
    interaction?: ModelDescriptor['interaction']
    funding?: 'account-quota'
    session?: Readonly<{trigger: ModelSessionDescriptor['session']['trigger']}>
    input_modalities?: readonly string[]
    output_modalities?: readonly string[]
    supported_parameters?: readonly string[]
    tool_choice?: readonly ToolChoiceMode[]
    context_length?: Readonly<{ minimum: number }>
  }>
  [key: string]: Json
}>

// Execution projections retain the resource's operations, authorization and
// accounting. They own neither a second connection nor another resource registry.
export type GenerationBinding = Readonly<{resource: GenerationResource; descriptor: GenerationDescriptor; identity: string; generation: Generation}>
export type ClassificationBinding = Readonly<{resource: ClassificationResource; descriptor: ClassificationDescriptor; identity: string; classification: Classification}>
export type TranscriptionBinding = Readonly<{resource: TranscriptionResource; descriptor: TranscriptionDescriptor; identity: string; transcription: Transcription}>
export type EmbeddingBinding = Readonly<{resource: EmbeddingResource; descriptor: EmbeddingDescriptor; identity: string; embedding: Embedding}>
export type MediaGenerationBinding = Readonly<{resource: MediaGenerationResource; descriptor: MediaGenerationDescriptor; identity: string;
  media: Tool & Readonly<{admission?: Json; prepare(input: Json, settings: Readonly<Record<string, Json>>): Json}>}>
export type ModelSessionBinding = Readonly<{resource: ModelSessionResource; descriptor: ModelSessionDescriptor; identity: string;
  session: Tool & Readonly<{admission?: Json; prepare(input: ModelSessionInput, settings: Readonly<Record<string, Json>>): Json}>}>
export type TextModelBinding = GenerationBinding | ClassificationBinding
export type ModelBinding = TextModelBinding | TranscriptionBinding | ModelSessionBinding | EmbeddingBinding | MediaGenerationBinding

type TextNeeds = Readonly<{ operation: 'generation'; tools: boolean; structured_output: boolean; tool_choice?: ToolChoiceMode }> | Readonly<{ operation: 'classification' }>
  | Readonly<{operation?: 'generation' | 'classification'; tools: boolean; structured_output: boolean; tool_choice?: ToolChoiceMode}>
type SessionNeeds = Readonly<{operation: 'generation'; interaction: 'session'; tools: boolean; structured_output: boolean; tool_choice?: ToolChoiceMode}>
type RoutineNeeds = Readonly<{interaction: 'any'; tools: boolean; structured_output: boolean; tool_choice?: ToolChoiceMode}>
type Needs = TextNeeds | SessionNeeds | RoutineNeeds | Readonly<{operation: 'transcription'}> | Readonly<{operation: 'embedding'}> | Readonly<{operation: MediaGenerationDescriptor['operation']}>

export class ModelCatalog {
  #connections: readonly ModelBinding[]
  #preference: readonly string[]
  readonly #accounting: ModelAccounting | undefined
  readonly #attachments: AudioAttachments | undefined

  constructor(resources: readonly ModelOperationResource[], preference: readonly string[] = [], accounting?: ModelAccounting, attachments?: AudioAttachments) {
    this.#accounting = accounting
    this.#attachments = attachments
    const ids = new Set<string>()
    this.#connections = resources.map(resource => {
      if (!isModelOperationResource(resource)) throw new Error('Catalog requires a model resource implementation')
      const d = resource.descriptor
      if (ids.has(d.connection)) throw new Error('Duplicate model connection')
      ids.add(d.connection)
      if (resource instanceof ModelSessionResource) {
        const operation = modelSessionOperation(resource, accounting, attachments)
        return Object.freeze({resource, descriptor: resource.descriptor, identity: resource.identity,
          session: Object.freeze({...operation, prepare: resource.prepare.bind(resource),
            ...(resource.unavailable === undefined ? {} : {unavailable: resource.unavailable}),
            ...(resource.admission === undefined ? {} : {admission: immutable(resource.admission)})})})
      }
      const operation = resource
      const metered = accounting?.bind(d, operation) ?? operation
      const authorize = resource.authorize.bind(resource)
      const execute = metered.execute.bind(metered), recover = metered.recover?.bind(metered)
      const configured = Object.freeze({ definition: immutable(operation.definition),
        ...(operation.unavailable === undefined ? {} : {unavailable: operation.unavailable}),
        ...(operation.admission === undefined ? {} : {admission: immutable(operation.admission)}),
        ...(resource instanceof GenerationResource && resource.admit ? {admit: resource.admit.bind(resource)} : {}),
        prepare: operation.prepare.bind(operation), execute: async (...args: Parameters<Tool['execute']>) => {
          const call = args[1]
          call.signal.throwIfAborted()
          try {await authorize?.()} catch {
            call.signal.throwIfAborted()
            return {isError: true, content: {error: {type: 'connection_unavailable',
              message: 'The selected model connection could not retain its authorized access. Restore the original access or explicitly prepare a new connection. No model request was dispatched.'}}}
          }
          call.signal.throwIfAborted()
          return retryableModelResult(await execute(...args))
        },
        ...(recover ? {recover: async (...args: Parameters<NonNullable<Tool['recover']>>) => {
          args[1].signal.throwIfAborted()
          try {await authorize?.()} catch {args[1].signal.throwIfAborted(); return undefined}
          args[1].signal.throwIfAborted()
          const result = await recover(...args)
          return result === undefined ? undefined : retryableModelResult(result)
        }} : {}) })
      return Object.freeze({ resource, descriptor: d, identity: resource.identity, ...(resource instanceof GenerationResource
        ? { generation: configured } : resource instanceof ClassificationResource ? { classification: configured }
          : resource instanceof EmbeddingResource ? {embedding: configured} : resource instanceof MediaGenerationResource ? {media: configured} : {transcription: configured}) }) as ModelBinding
    })
    if (new Set(preference).size !== preference.length || preference.some(id => !ids.has(id))) throw new Error('Invalid model preference')
    this.#preference = Object.freeze([...preference])
  }

  resources(): readonly ModelOperationResource[] {return Object.freeze(this.#connections.map(connection => connection.resource))}

  // The catalog joins real supplier resources once. Existing projections keep
  // their captured operations; adding supply cannot replace an accepted owner.
  supply(resources: readonly ModelOperationResource[], preference: readonly string[] = this.#preference): void {
    const candidate = new ModelCatalog(resources, [], this.#accounting, this.#attachments)
    const ids = new Set(this.#connections.map(connection => connection.descriptor.connection))
    for (const connection of candidate.#connections) {
      if (ids.has(connection.descriptor.connection)) throw new Error('Duplicate model connection')
      ids.add(connection.descriptor.connection)
    }
    if (new Set(preference).size !== preference.length || preference.some(id => !ids.has(id))) throw new Error('Invalid model preference')
    this.#connections = Object.freeze([...this.#connections, ...candidate.#connections])
    this.#preference = Object.freeze([...preference])
  }

  get bindings(): readonly Binding[] {
    return this.#connections.map(connection => {
      if ('transcription' in connection || 'embedding' in connection || 'media' in connection) {
        const operation = 'embedding' in connection ? connection.embedding : 'media' in connection ? connection.media : connection.transcription
        const prepare = (args: unknown) => {
          validateInput(operation.definition, args)
          return 'embedding' in connection ? connection.embedding.prepare(args as EmbeddingInput, connection.descriptor.defaults)
            : 'media' in connection ? connection.media.prepare(args as Json, connection.descriptor.defaults)
              : connection.transcription.prepare(args as TranscriptionInput, connection.descriptor.defaults)
        }
        return {id: connection.descriptor.connection, version: modelBindingVersion(connection), tool: {...operation,
          execute: async (args: unknown, call: Parameters<Tool['execute']>[1]) => {
            let request: Json
            try {request = prepare(args)} catch (error) {
              if (!(error instanceof ModelConstraintError)) throw error
              return {isError: true, content: error.content}
            }
            return operation.execute(request, call)
          },
          ...(operation.recover ? {recover: async (args: unknown, call: Parameters<Tool['execute']>[1]) => {
            let request: Json
            try {request = prepare(args)} catch (error) {if (error instanceof ModelConstraintError) return undefined; throw error}
            return operation.recover!(request, call)
          }} : {})}}
      }
      const operation = 'generation' in connection ? connection.generation : 'session' in connection ? connection.session : connection.classification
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

  describe(connections: ReadonlySet<string>): Readonly<{ models: readonly (ModelDescriptor & {admission?: Json; unavailable?: string})[]; preference: readonly string[] }> {
    return immutable({
      models: this.#connections.filter(item => connections.has(item.descriptor.connection)).map(item => {
        const d = item.descriptor, operation = 'generation' in item ? item.generation : 'classification' in item ? item.classification : 'session' in item ? item.session : 'embedding' in item ? item.embedding : 'media' in item ? item.media : item.transcription
        return {...d, ...(d.operation === 'generation' ? {tool_choice: d.tools ? d.tool_choice ?? ['auto', 'none'] as const : []} : {}),
          ...(operation.unavailable === undefined ? {} : {unavailable: operation.unavailable}),
          ...(operation.admission === undefined ? {} : {admission: operation.admission})}
      })
        .sort((a, b) => compare(a.connection, b.connection)),
      preference: this.#preference.filter(id => connections.has(id)),
    })
  }

  // What an author needs to choose a model: identity, capabilities, setting
  // names, the effort scale and price. Full settings schemas stay here.
  summarize(connections: ReadonlySet<string>): Readonly<{preference: readonly string[]; models: readonly Json[]}> {
    const {models, preference} = this.describe(connections)
    return immutable({preference, models: models.map(model => {
      const settings = isObject(model.settings.properties) ? model.settings.properties : {}
      const effort = isObject(settings.effort) && Array.isArray(settings.effort.enum) ? settings.effort.enum : undefined
      const {extra_body: _, stream_timeout: __, ...defaults} = model.defaults
      const extra = model as Readonly<Record<string, Json | undefined>>
      return immutable({connection: model.connection, id: model.id, provider: model.provider, operation: model.operation,
        interaction: model.interaction, input_modalities: model.input_modalities, output_modalities: model.output_modalities,
        ...Object.fromEntries(['context_length', 'max_output_tokens', 'tools', 'structured_output', 'funding', 'unavailable']
          .flatMap(key => extra[key] === undefined ? [] : [[key, extra[key]!]])),
        ...(Object.keys(settings).length ? {settings: Object.keys(settings)} : {}), ...(effort ? {effort} : {}),
        ...(Object.keys(defaults).length ? {defaults} : {}), ...(model.pricing ? {pricing: model.pricing} : {})})
    })})
  }

  resolve(selection: ModelSelection, needs: SessionNeeds, connections?: ReadonlySet<string>): ModelSessionBinding & {settings: Readonly<Record<string, Json>>}
  resolve(selection: ModelSelection, needs: RoutineNeeds, connections?: ReadonlySet<string>): (TextModelBinding | ModelSessionBinding) & {settings: Readonly<Record<string, Json>>}
  resolve(selection: ModelSelection, needs: Extract<TextNeeds, { operation: 'generation' }>, connections?: ReadonlySet<string>): GenerationBinding & { settings: Readonly<Record<string, Json>> }
  resolve(selection: ModelSelection, needs: Extract<Needs, { operation: 'classification' }>, connections?: ReadonlySet<string>): ClassificationBinding & { settings: Readonly<Record<string, Json>> }
  resolve(selection: ModelSelection, needs: Extract<Needs, {operation: 'transcription'}>, connections?: ReadonlySet<string>): TranscriptionBinding & {settings: Readonly<Record<string, Json>>}
  resolve(selection: ModelSelection, needs: Extract<Needs, {operation: 'embedding'}>, connections?: ReadonlySet<string>): EmbeddingBinding & {settings: Readonly<Record<string, Json>>}
  resolve(selection: ModelSelection, needs: Extract<Needs, {operation: MediaGenerationDescriptor['operation']}>, connections?: ReadonlySet<string>): MediaGenerationBinding & {settings: Readonly<Record<string, Json>>}
  resolve(selection: ModelSelection, needs: TextNeeds, connections?: ReadonlySet<string>): TextModelBinding & {settings: Readonly<Record<string, Json>>}
  resolve(selection: ModelSelection, needs: Needs, connections?: ReadonlySet<string>): ModelBinding & { settings: Readonly<Record<string, Json>> }
  resolve(selection: ModelSelection, needs: Needs, connections?: ReadonlySet<string>): ModelBinding & { settings: Readonly<Record<string, Json>> } {
    validateSelection(selection)
    const { provider, id, select, ...overrides } = selection
    const candidates: (ModelBinding & { settings: Readonly<Record<string, Json>> })[] = []
    let denied = false
    const unavailable: Json[] = []
    for (const connection of this.#connections) {
      const d = connection.descriptor
      if (!('interaction' in needs && needs.interaction === 'any')
        && (d.interaction === 'session') !== ('interaction' in needs && needs.interaction === 'session')) continue
      if ('tools' in needs && !['generation', 'classification'].includes(d.operation)) continue
      if ('operation' in needs && needs.operation !== undefined && d.operation !== needs.operation) continue
      const reasons: string[] = []
      const operation = 'generation' in connection ? connection.generation : 'classification' in connection ? connection.classification : 'session' in connection ? connection.session : 'embedding' in connection ? connection.embedding : 'media' in connection ? connection.media : connection.transcription
      if (operation.unavailable !== undefined) reasons.push(operation.unavailable)
      if (provider !== undefined && (d.provider !== provider || d.id !== id)) reasons.push('provider/id do not match')
      if ('tools' in needs && d.operation === 'generation') {
        if (needs.tools && !d.tools) reasons.push('tools are unsupported')
        if (needs.tool_choice && !supportsToolChoice(d.tool_choice, needs.tool_choice)) reasons.push(`tool_choice ${needs.tool_choice} is unsupported`)
        if (needs.structured_output && !d.structured_output) reasons.push('structured output is unsupported')
      }
      if (select) {
        if (select.operation !== d.operation) reasons.push('operation does not match')
        if (select.interaction !== undefined && select.interaction !== d.interaction) reasons.push('interaction does not match')
        if (select.funding !== undefined && select.funding !== d.funding) reasons.push('funding does not match')
        if (select.session && (d.interaction !== 'session' || !('session' in d) || select.session.trigger !== d.session.trigger)) reasons.push('session trigger does not match')
        if (select.input_modalities?.some(m => !d.input_modalities.includes(m))) reasons.push('input modalities do not match')
        if (select.output_modalities?.some(m => !d.output_modalities.includes(m))) reasons.push('output modalities do not match')
        if (select.supported_parameters?.some(p => p === 'tools' ? d.operation !== 'generation' || !d.tools : !Object.hasOwn(d.settings.properties ?? {}, p))) reasons.push('required parameters are unsupported')
        if (select.tool_choice?.some(mode => d.operation !== 'generation' || !d.tools || !supportsToolChoice(d.tool_choice, mode))) reasons.push('required tool_choice modes are unsupported')
        if (select.context_length && (!('context_length' in d) || d.context_length < select.context_length.minimum)) reasons.push('context capacity is unavailable or below the required minimum')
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
          output_modalities:d.output_modalities, ...('context_length' in d ? {context_length:d.context_length} : {}), settings:d.settings, defaults:d.defaults,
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

export const modelSelectionFields = Object.freeze(['operation', 'interaction', 'input_modalities', 'output_modalities', 'supported_parameters', 'tool_choice', 'context_length', 'session', 'funding'])
export const textModelOperations = Object.freeze(['generation', 'classification'])
export const modelOperations = Object.freeze([...textModelOperations, 'transcription', 'embedding', 'image-generation', 'video-generation'])
export const modelInteractions = Object.freeze(['request', 'stream', 'session'])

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
    if (s.funding !== undefined && s.funding !== 'account-quota') throw new Error('Unsupported model funding requirement')
    if (s.interaction !== undefined && !modelInteractions.includes(s.interaction)) throw new Error('Invalid interaction requirement')
    if (s.session !== undefined && (s.interaction !== 'session' || s.operation !== 'generation' || !isObject(s.session)
      || !hasKeys(s.session, ['trigger']) || !['explicit', 'voice_activity'].includes(s.session.trigger)))
      throw new Error('Session trigger requires generation/session and exactly trigger: explicit or voice_activity')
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
