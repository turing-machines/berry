import {Content} from '../memory/content.ts'
import type {Value} from '../memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {isModelKind, type ModelKind} from './kind.ts'

// Compilation and placement address the same requirement. A default belongs
// to its operation kind, even when two kinds use the same provider credential.
export function modelRequirement(kind: ModelKind, selection?: Readonly<{provider: string; model: string; config?: Readonly<Record<string, Value>>}>): Content {
  if (!selection) return new Content({kind}, 4096)
  const config = selection.config && Object.keys(selection.config).length ? selection.config : undefined
  return new Content({kind, provider: selection.provider, model: selection.model, ...(config && {config})}, 4096)
}

export function readModelRequirement(requirement: Content): Readonly<{kind: ModelKind; provider?: string; model?: string; config?: Readonly<Record<string, Value>>}> {
  const value = requirement.value
  if (!isObject(value) || !hasKeys(value, ['kind'], ['provider', 'model', 'config']) || !isModelKind(value.kind)
    || ('model' in value) !== ('provider' in value)
    || value.model !== undefined && (typeof value.model !== 'string' || !value.model.trim()
      || typeof value.provider !== 'string' || !value.provider.trim())
    || value.config !== undefined && !isObject(value.config)) throw new Error('Invalid model requirement')
  return value as Readonly<{kind: ModelKind; provider?: string; model?: string; config?: Readonly<Record<string, Value>>}>
}
