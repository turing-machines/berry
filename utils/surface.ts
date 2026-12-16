import {hasKeys, isObject} from './object.ts'

export type Surface = Readonly<{surface: string; revision: number}>
export const surfacePrefix = 'surface:'
const id = new RegExp(`^${surfacePrefix}[0-9a-f]{64}$`)
export const surfaceSchema = {type: 'object', properties: {surface: {type: 'string', pattern: id.source},
  revision: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER}}, required: ['surface', 'revision'], additionalProperties: false} as const

export const isSurfaceId = (value: unknown): value is string => typeof value === 'string' && id.test(value)

export function isSurface(value: unknown): value is Surface {
  return isObject(value) && hasKeys(value, surfaceSchema.required) && isSurfaceId(value.surface)
    && Number.isSafeInteger(value.revision) && Number(value.revision) >= surfaceSchema.properties.revision.minimum
}

export function readSurface(value: unknown): Surface {
  if (!isSurface(value)) throw new Error('Invalid surface reference')
  return value
}
