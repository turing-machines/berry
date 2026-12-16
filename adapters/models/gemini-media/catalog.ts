import {Content} from '../../../runtime/memory/content.ts'
import {capture, type Value} from '../../../runtime/memory/value.ts'
import {isObject} from '../../../utils/object.ts'

export type MediaKind = 'image' | 'clip' | 'music'
export type MediaProfile = Readonly<{kind: MediaKind; id: string; operation: string; max_output_tokens?: number;
  context_length?: number; source: string; observed_at: string; pricing: Value}>

export function mediaProfiles(rows: Iterable<Record<string, unknown>>): ReadonlyMap<string, MediaProfile> {
  const models = new Map<string, MediaProfile>()
  for (const row of rows) {
    const kind = row.operation === 'video-generation' ? 'clip' : row.operation === 'image-generation' ? 'image' : row.operation === 'music-generation' ? 'music' : undefined
    if (!kind) continue
    if (typeof row.id !== 'string' || !/^[a-z0-9.-]+$/.test(row.id) || models.has(row.id)
      || typeof row.source !== 'string' || typeof row.observed_at !== 'string'
      || !Array.isArray(row.pricing) || !row.pricing.length || row.pricing.some(rate => !isObject(rate) || rate.currency !== 'USD'
        || typeof rate.quantity !== 'string' || typeof rate.unit !== 'string' || typeof rate.amount !== 'string' || !/^\d+(\.\d+)?$/.test(rate.amount))
      || kind !== 'music' && (![row.context_length, row.max_output_tokens].every(n => Number.isSafeInteger(n) && Number(n) > 0)))
      throw new Error('Invalid Gemini media profile')
    models.set(row.id, capture({...row, kind}, 4096) as MediaProfile)
  }
  return models
}

export const mediaRequirements = Object.freeze({
  generate: new Content({kind: 'media.generate', provider: 'gemini'}, 1024),
  result: new Content({kind: 'media.result', provider: 'gemini'}, 1024),
})
