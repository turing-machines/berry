import {hasKeys, isObject} from '../../utils/object.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {readSurface, type Surface} from './surface.ts'

const formatName = /^[a-z][a-z0-9.-]{0,63}$/
// A presented surface names its format, as an MCP resource link names its
// mimeType, so a reader places it
// before it resolves the publication. Only the reference identifies it.
export type PresentedSurface = Surface & Readonly<{format?: string}>
export type PresentationItem = Readonly<{text: string}> | PresentedSurface
export type Presentation = Readonly<{presentation: readonly PresentationItem[]}>
// Presentation is an explicit output profile, separate from model media content.
// Recognition never authorizes a surface: the host must resolve its publication.
export function readPresentation(value: Value): Presentation | undefined {
  if (!isObject(value) || !hasKeys(value, ['presentation'])) return undefined
  if (!Array.isArray(value.presentation) || !value.presentation.length || value.presentation.length > 32) throw new Error('Invalid presentation items')
  for (const item of value.presentation) {
    if (isObject(item) && hasKeys(item, ['text']) && typeof item.text === 'string') continue
    const {format, ...reference} = isObject(item) ? item : {format: undefined}
    readSurface(reference)
    if (format !== undefined && (typeof format !== 'string' || !formatName.test(format))) throw new Error('Invalid presented surface format')
  }
  return value as Presentation
}
