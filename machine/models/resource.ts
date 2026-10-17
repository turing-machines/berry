import {Resource, type ResourceInterface} from '../resource.ts'
import type {Tool, ToolResult} from '../control/tool.ts'
import type {ToolDefinition} from '../control/tool-definition.ts'
import {address, type Json} from '../memory/value.ts'
import {readModelDescriptor, type ModelDescriptor, type GenerationDescriptor, type ClassificationDescriptor, type TranscriptionDescriptor, type ModelSessionDescriptor, type EmbeddingDescriptor, type MediaGenerationDescriptor} from './descriptor.ts'
import type {ModelSessionInput, ModelSession} from './session.ts'
import type {Clock} from '../control/clock.ts'
import type {Generation, GenerationInput} from './generation.ts'
import type {Classification, ClassificationInput} from './classification.ts'
import type {Transcription, TranscriptionInput} from './transcription.ts'
import type {Embedding, EmbeddingInput} from './embedding.ts'
import type {ResourceDescription} from '../resource.ts'

// Disposable public description of an already supplied model. The descriptor
// remains owned by that resource; this projection grants no use.
export type ModelResourceDescription = ResourceDescription & Readonly<{model: ModelDescriptor; unavailable?: string}>

export type ModelAccess = Readonly<{identity: string; authorize?(): Promise<void>}>

// The concrete implementation owns the connection and its operations. The
// catalog projects admitted Tools and observations from this same owner.
export abstract class ModelResource<D extends ModelDescriptor = ModelDescriptor> extends Resource {
  readonly #descriptor: D
  readonly #authorize: (() => Promise<void>) | undefined

  protected constructor(descriptor: D, access: ModelAccess) {
    const captured = readModelDescriptor(descriptor) as D
    super(captured.provider, captured.connection, access.identity)
    this.#descriptor = captured
    if (access.authorize !== undefined && typeof access.authorize !== 'function') throw new Error('Invalid resource authorization')
    this.#authorize = access.authorize?.bind(access)
  }

  get descriptor(): D {return this.#descriptor}
  // New selection can be unavailable while the original recovery interface remains usable.
  get unavailable(): string | undefined {return undefined}
  async authorize(): Promise<void> {await this.#authorize?.()}
}

const generationInterfaces = Object.freeze([Object.freeze({name: 'berry.generation', version: 1})])
const classificationInterfaces = Object.freeze([Object.freeze({name: 'berry.classification', version: 1})])
const transcriptionInterfaces = Object.freeze([Object.freeze({name: 'berry.transcription', version: 1})])
const embeddingInterfaces = Object.freeze([Object.freeze({name: 'berry.embedding', version: 1})])
const mediaGenerationInterfaces = Object.freeze([Object.freeze({name: 'berry.media-generation', version: 1})])

export abstract class MediaGenerationResource extends ModelResource<MediaGenerationDescriptor> {
  protected constructor(descriptor: MediaGenerationDescriptor, access: ModelAccess) {
    super(descriptor, access)
    if (!['image-generation', 'video-generation'].includes(descriptor.operation) || descriptor.interaction !== 'request')
      throw new Error('Media resource requires a finite image or video generation descriptor')
  }
  get interfaces(): readonly ResourceInterface[] {return mediaGenerationInterfaces}
  abstract readonly definition: ToolDefinition
  get admission(): Json | undefined {return undefined}
  abstract prepare(input: Json, settings: Readonly<Record<string, Json>>): Json
  abstract execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult>
  recover?(args: unknown, call: Parameters<NonNullable<Tool['recover']>>[1]): Promise<ToolResult | undefined>
}

export abstract class GenerationResource extends ModelResource<GenerationDescriptor> implements Generation {
  protected constructor(descriptor: GenerationDescriptor, access: ModelAccess) {
    super(descriptor, access)
    if (descriptor.operation !== 'generation' || !['request', 'stream'].includes(descriptor.interaction)) throw new Error('Generation resource requires a finite generation descriptor')
  }
  get interfaces(): readonly ResourceInterface[] {return generationInterfaces}
  abstract readonly definition: ToolDefinition
  get admission(): Json | undefined {return undefined}
  admit?(input: GenerationInput): Promise<GenerationInput>
  abstract prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>, contextChanged?: boolean): Json
  abstract execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult>
  recover?(args: unknown, call: Parameters<NonNullable<Tool['recover']>>[1]): Promise<ToolResult | undefined>
}

export abstract class ClassificationResource extends ModelResource<ClassificationDescriptor> implements Classification {
  protected constructor(descriptor: ClassificationDescriptor, access: ModelAccess) {
    super(descriptor, access)
    if (descriptor.operation !== 'classification') throw new Error('Classification resource requires a classification descriptor')
  }
  get interfaces(): readonly ResourceInterface[] {return classificationInterfaces}
  abstract readonly definition: ToolDefinition
  get admission(): Json | undefined {return undefined}
  abstract prepare(input: ClassificationInput, settings: Readonly<Record<string, Json>>): Json
  abstract execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult>
  recover?(args: unknown, call: Parameters<NonNullable<Tool['recover']>>[1]): Promise<ToolResult | undefined>
}

export abstract class TranscriptionResource extends ModelResource<TranscriptionDescriptor> implements Transcription {
  protected constructor(descriptor: TranscriptionDescriptor, access: ModelAccess) {
    super(descriptor, access)
    if (descriptor.operation !== 'transcription') throw new Error('Transcription resource requires a transcription descriptor')
  }
  get interfaces(): readonly ResourceInterface[] {return transcriptionInterfaces}
  abstract readonly definition: ToolDefinition
  get admission(): Json | undefined {return undefined}
  abstract prepare(input: TranscriptionInput, settings: Readonly<Record<string, Json>>): Json
  abstract execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult>
  recover?(args: unknown, call: Parameters<NonNullable<Tool['recover']>>[1]): Promise<ToolResult | undefined>
}

export abstract class EmbeddingResource extends ModelResource<EmbeddingDescriptor> implements Embedding {
  protected constructor(descriptor: EmbeddingDescriptor, access: ModelAccess) {
    super(descriptor, access)
    if (descriptor.operation !== 'embedding') throw new Error('Embedding resource requires an embedding descriptor')
  }
  get interfaces(): readonly ResourceInterface[] {return embeddingInterfaces}
  abstract readonly definition: ToolDefinition
  get admission(): Json | undefined {return undefined}
  abstract prepare(input: EmbeddingInput, settings: Readonly<Record<string, Json>>): Json
  abstract execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult>
  recover?(args: unknown, call: Parameters<NonNullable<Tool['recover']>>[1]): Promise<ToolResult | undefined>
}

export abstract class ModelSessionResource extends ModelResource<ModelSessionDescriptor> {
  readonly clock: Clock
  protected constructor(descriptor: ModelSessionDescriptor, access: ModelAccess, clock: Clock) {
    super(descriptor, access)
    if (descriptor.interaction !== 'session') throw new Error('Session resource requires a session descriptor')
    this.clock = clock
  }
  get interfaces(): readonly ResourceInterface[] {return sessionInterfaces}
  abstract readonly definition: ToolDefinition
  get admission(): Json | undefined {return undefined}
  abstract prepare(input: ModelSessionInput, settings: Readonly<Record<string, Json>>): Json
  // Open establishes context, with no billable input processing or inference.
  // The returned use owns the connection and joined cleanup, not another registry.
  abstract open(args: unknown, signal: AbortSignal, context?: Readonly<{callId: string}>): Promise<ModelSession>
}
const sessionInterfaces = Object.freeze([Object.freeze({name: 'berry.model-session', version: 1})])

export type ModelOperationResource = GenerationResource | ClassificationResource | TranscriptionResource | ModelSessionResource | EmbeddingResource | MediaGenerationResource

export function isModelOperationResource(resource: unknown): resource is ModelOperationResource {
  return resource instanceof GenerationResource || resource instanceof ClassificationResource || resource instanceof TranscriptionResource || resource instanceof ModelSessionResource || resource instanceof EmbeddingResource || resource instanceof MediaGenerationResource
}

export function modelExecution<T extends ModelDescriptor>(descriptor: T): Omit<T, 'pricing' | 'source' | 'observed_at'> {
  const {pricing: _pricing, source: _source, observed_at: _observed, ...execution} = descriptor
  return execution
}

export function modelBindingVersion(resource: Readonly<{descriptor: ModelDescriptor; identity: string}>): string {
  return address({model: modelExecution(resource.descriptor), connection: resource.identity})
}
