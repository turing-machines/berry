import { hasKeys, isObject } from '../../utils/object.ts'
import type { Json } from '../memory/value.ts'

export type SurfaceReference = Readonly<{surface: string; revision: number}>
export type PresentationItem = Readonly<{text: string}> | SurfaceReference
export type Presentation = Readonly<{presentation: readonly PresentationItem[]}>
export const actionName = /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/

// Presentation is an explicit output profile, separate from model media content.
// Recognition never authorizes a surface: the host must resolve its publication.
export function readSurface(value: unknown): SurfaceReference {
  if (!isObject(value) || !hasKeys(value, ['surface', 'revision'])
    || typeof value.surface !== 'string' || !/^surface:[a-f0-9]{64}$/.test(value.surface)
    || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1) throw new Error('Invalid surface reference')
  return value as SurfaceReference
}

export function readPresentation(value: Json): Presentation | undefined {
  if (!isObject(value) || !hasKeys(value, ['presentation'])) return undefined
  if (!Array.isArray(value.presentation) || !value.presentation.length || value.presentation.length > 32) throw new Error('Invalid presentation items')
  for (const item of value.presentation) {
    if (isObject(item) && hasKeys(item, ['text']) && typeof item.text === 'string') continue
    readSurface(item)
  }
  return value as Presentation
}
