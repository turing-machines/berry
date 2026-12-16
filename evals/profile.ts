import {modelAdapters} from '../host/models.ts'
import {modelCatalog} from '../host/model-catalog.ts'
import type {EvaluationModel} from './scenario.ts'

export function generationModel(model: unknown, fallback?: EvaluationModel): EvaluationModel {
  if (model === undefined && fallback) return fallback
  const provider = fallback?.provider ?? 'openrouter'
  const supplier = modelAdapters[provider]
  if (supplier) {
    const match = modelCatalog(provider, supplier).candidates.find(candidate =>
      candidate.kind === 'generation' && (model === undefined ? candidate.selected : candidate.model === model))
    if (match) return {provider, model: match.model}
  }
  throw new Error('Supply a generation model ID for ' + provider)
}
