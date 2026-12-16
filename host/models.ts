import {anthropic} from '../adapters/models/anthropic/provider.ts'
import {gemini} from '../adapters/models/gemini/provider.ts'
import {openai} from '../adapters/models/openai/provider.ts'
import type {Model, ModelAdapter, ModelSupplier, PublishedModels} from '../adapters/models/model.ts'
import {openrouter} from '../adapters/models/openrouter/provider.ts'
import {isModelKind, type ModelKind} from '../runtime/models/kind.ts'
import type {Content} from '../runtime/memory/content.ts'
import {readModelRequirement} from '../runtime/models/requirement.ts'

export type {ModelAdapter, ModelSupplier, PublishedModels}

export class ModelAccessRequired extends Error {
  static readonly reason = 'MODEL_ACCESS_REQUIRED'
  static readonly #selection = 'MODEL_CHOICE_REQUIRED_'
  readonly provider: string | undefined
  readonly kind: ModelKind | undefined
  constructor(message: string, provider?: string, kind?: ModelKind) {super(message); this.provider = provider; this.kind = kind}

  get reason() {
    if (this.kind) return ModelAccessRequired.#selection + this.kind.toUpperCase()
    return this.provider ? ModelAccessRequired.reason + '_' + this.provider.toUpperCase().replaceAll('-', '_') : ModelAccessRequired.reason
  }

  static from(reason: string, message: string) {
    if (reason.startsWith(this.#selection)) {
      const kind = reason.slice(this.#selection.length).toLowerCase()
      if (isModelKind(kind)) return new ModelAccessRequired(message, undefined, kind)
    }
    if (reason === this.reason) return new ModelAccessRequired(message)
    const prefix = this.reason + '_'
    if (reason.startsWith(prefix)) return new ModelAccessRequired(message, reason.slice(prefix.length).toLowerCase().replaceAll('_', '-'))
  }
}

export class ModelUnavailable extends TypeError {
  readonly reason = 'MODEL_UNAVAILABLE'
}

export const modelAdapters: Readonly<Record<string, ModelAdapter>> = Object.freeze({openrouter, gemini})
export const modelSuppliers: Readonly<Record<string, ModelSupplier>> = Object.freeze({openai, anthropic})

export type ModelCandidate = Pick<Model, 'id' | 'kind' | 'provider' | 'model'>
export function resolveModel<T extends ModelCandidate>(requirement: Content, supplied: readonly T[], selected?: string): T {
  const value = readModelRequirement(requirement), ids = new Set<string>()
  for (const model of supplied) {
    if (!model.provider.trim() || !model.model.trim() || !model.id.trim() || ids.has(model.id)) {
      throw new Error('Invalid or duplicate supplied model binding')
    }
    ids.add(model.id)
  }
  const matches = supplied.filter(model => model.kind === value.kind && (value.model === undefined ? model.id === selected
    : model.provider === value.provider && model.model === value.model))
  if (matches.length !== 1) throw new ModelUnavailable(matches.length ? 'Ambiguous model selection' : value.model
    ? 'Selected model is unavailable: ' + value.provider + '/' + value.model + ' for ' + value.kind + '.'
    : 'Selected model is unavailable for ' + value.kind + '. Choose a provider that offers this operation.')
  return matches[0]!
}
