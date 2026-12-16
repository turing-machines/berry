import type {ProviderAuthentication} from './connection.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Embedding} from '../../runtime/models/embedding.ts'
import type {ModelKind} from '../../runtime/models/kind.ts'
import type {transcriptionKind} from '../../runtime/models/transcription.ts'
import type {Logger} from '../../utils/log.ts'
import {Resource} from '../resource.ts'
import type {ModelAccess} from './access.ts'
import type {ModelFunding} from './funding.ts'

export type ModelAdapter = ProviderAuthentication & Readonly<{
  connection(key: string): Request
  catalog: URL
  create(configuration: Content, access: ModelAccess, send: typeof fetch, log?: Logger, admit?: ModelFunding): Model
  options?(defaults: Record<string, unknown>, model: Record<string, unknown>): Record<string, unknown>
  transcription?(id: string, row: Record<string, unknown>, access: ModelAccess, send: typeof fetch, log?: Logger): Model<typeof transcriptionKind>
}>

export type PublishedModels = Readonly<{
  models: readonly Model[]
  transcription?(key: string): Model<typeof transcriptionKind> | undefined
}>

// Reserve enough output headroom for reasoning tokens plus long replies while
// never consuming more than a quarter of smaller context windows.
export function defaultOutputTokens(maxOutputTokens: number, contextTokens?: number): number {
  return Math.min(32768, maxOutputTokens, contextTokens ? Math.max(1, Math.floor(contextTokens / 4)) : maxOutputTokens)
}

export type ModelSupplier = ProviderAuthentication & Readonly<{
  id: string
  discover(access: ModelAccess, signal: AbortSignal, log?: Logger, send?: typeof fetch): Promise<PublishedModels>
}>

// One configured route can be selected and granted independently, even when
// another route serves the same upstream model with different credentials.
export class Model<K extends ModelKind | typeof transcriptionKind = ModelKind> extends Resource {
  readonly kind: K
  readonly #embedding: Embedding | undefined
  readonly model: string
  readonly preferred: boolean
  readonly binding: BindingDefinition

  constructor(provider: string, model: string, kind: K, binding: BindingDefinition,
    options: Readonly<{preferred?: boolean; embedding?: Embedding}> = {}) {
    const body = new Content(binding.body, Number.MAX_SAFE_INTEGER)
    const selection = new Content({model, kind, body: body.ref}, 8192)
    super({package: provider, id: binding.id, identity: selection.ref})
    this.model = model
    this.kind = kind
    this.binding = Object.freeze({...binding, body: body.value})
    if ((kind === 'embedding') !== !!options.embedding) throw new Error('An embedding model must supply its vector space')
    this.#embedding = options.embedding
    this.preferred = options.preferred ?? false
    Object.freeze(this)
  }

  get provider() {return this.package}
  get interfaces() {return [{name: this.kind, version: 1}]}
  override describe() {
    return Object.freeze({...super.describe(), model: Object.freeze({provider: this.provider, id: this.model,
      connection: this.id, operation: this.kind, ...(this.#embedding && {embedding: this.#embedding.spec})})})
  }
}
