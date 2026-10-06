import {Resource, type ResourceInterface} from '../resource.ts'
import type {Tool, ToolResult} from '../control/tool.ts'
import type {ToolDefinition} from '../control/tool-definition.ts'
import {address, type Json} from '../memory/value.ts'
import {readModelDescriptor, type ModelDescriptor, type GenerationDescriptor, type ClassificationDescriptor, type TranscriptionDescriptor} from './descriptor.ts'
import type {Generation, GenerationInput} from './generation.ts'
import type {Classification, ClassificationInput} from './classification.ts'
import type {Transcription, TranscriptionInput} from './transcription.ts'

export type ModelAccess = Readonly<{identity: string; authorize?(): Promise<void>}>

// The concrete implementation owns the connection and its operations. The
// catalog projects admitted Tools and observations from this same owner.
export abstract class ModelResource<D extends ModelDescriptor = ModelDescriptor> extends Resource {
  readonly #descriptor: D
  readonly #authorize: (() => Promise<void>) | undefined

  protected constructor(descriptor: D, access: ModelAccess) {
    super(access.identity)
    this.#descriptor = readModelDescriptor(descriptor) as D
    if (access.authorize !== undefined && typeof access.authorize !== 'function') throw new Error('Invalid resource authorization')
    this.#authorize = access.authorize?.bind(access)
  }

  get descriptor(): D {return this.#descriptor}
  get id(): string {return this.#descriptor.connection}
  get component(): string {return this.#descriptor.provider}
  // New selection can be unavailable while the original recovery interface remains usable.
  get unavailable(): string | undefined {return undefined}
  async authorize(): Promise<void> {await this.#authorize?.()}
}

const generationInterfaces = Object.freeze([Object.freeze({name: 'berry.generation', version: 1})])
const classificationInterfaces = Object.freeze([Object.freeze({name: 'berry.classification', version: 1})])
const transcriptionInterfaces = Object.freeze([Object.freeze({name: 'berry.transcription', version: 1})])

export abstract class GenerationResource extends ModelResource<GenerationDescriptor> implements Generation {
  protected constructor(descriptor: GenerationDescriptor, access: ModelAccess) {
    super(descriptor, access)
    if (descriptor.operation !== 'generation') throw new Error('Generation resource requires a generation descriptor')
  }
  get interfaces(): readonly ResourceInterface[] {return generationInterfaces}
  abstract readonly definition: ToolDefinition
  get admission(): Json | undefined {return undefined}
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

export type ModelOperationResource = GenerationResource | ClassificationResource | TranscriptionResource

export function isModelOperationResource(resource: unknown): resource is ModelOperationResource {
  return resource instanceof GenerationResource || resource instanceof ClassificationResource || resource instanceof TranscriptionResource
}

export function modelExecution<T extends ModelDescriptor>(descriptor: T): Omit<T, 'pricing' | 'source' | 'observed_at'> {
  const {pricing: _pricing, source: _source, observed_at: _observed, ...execution} = descriptor
  return execution
}

export function modelBindingVersion(resource: Readonly<{descriptor: ModelDescriptor; identity: string}>): string {
  return address({model: modelExecution(resource.descriptor), connection: resource.identity})
}
