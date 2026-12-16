import type {Value} from '../../runtime/memory/value.ts'
import {isObject} from '../../utils/object.ts'

export function configSnapshot(value: unknown) {
  if (!isObject(value) || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1 || !isObject(value.config))
    throw new Error('Invalid runtime config response')
  return {revision: Number(value.revision), config: value.config as Readonly<Record<string, Value>>}
}
