import type {ErrorObject} from 'ajv'
import {isObject} from './object.ts'

export const diagnosticText = {type: 'string', minLength: 1, maxLength: 512} as const

// Only schema fields and array offsets may leave the validator. A dictionary
// key is caller data and can itself contain credentials or private text.
export function schemaDiagnostic(schema: Record<string, unknown>, errors: readonly ErrorObject[] | null | undefined): string {
  const last = errors?.at(-1)
  if (!last || !errors) return 'Value violates its schema'
  // A rejected branch alone is not the object's contract. Lead with the
  // enclosing failure and include bounded evidence from its alternatives.
  const failures = errors.length === 1 ? [last] : [last, ...errors.slice(0, Math.min(3, errors.length - 1))]
  return [...new Set(failures.map(error => expectation(schema, error)))].join('. ').slice(0, diagnosticText.maxLength)
}

function schemaAt(root: Record<string, unknown>, schemaPath: string): unknown {
  if (!schemaPath.startsWith('#/')) return undefined
  let current: unknown = root
  for (const segment of schemaPath.slice(2).split('/').slice(0, -1)) {
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (Array.isArray(current) && /^\d+$/.test(key)) current = current[Number(key)]
    else if (isObject(current) && Object.hasOwn(current, key)) current = current[key]
    else return undefined
  }
  return current
}

function expectation(schema: Record<string, unknown>, error: ErrorObject): string {
  let field: unknown = schema, path = 'data'
  for (const segment of error.instancePath.split('/').slice(1)) {
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (isObject(field) && isObject(field.properties) && Object.hasOwn(field.properties, key)) field = field.properties[key]
    else if (isObject(field) && field.type === 'array' && /^\d{1,10}$/.test(key)) field = field.items
    else {path += '/*'; break}
    if (segment.length > 64 || path.length > 160) {path += '/*'; break}
    path += '/' + segment
  }
  const choices = (values: readonly unknown[], limit = 6) => values.slice(0, limit).map(value =>
    value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string' && value.length <= 48
      ? JSON.stringify(value) : '…').concat(values.length > limit ? ['…'] : []).join(', ')
  let expectation = error.message ?? 'violates ' + error.keyword
  if (error.keyword === 'enum') expectation = 'must be one of ' + choices(error.params.allowedValues)
  if (error.keyword === 'const') expectation = 'must equal ' + choices([error.params.allowedValue])
  if (error.keyword === 'additionalProperties') {
    const owner = schemaAt(schema, error.schemaPath) ?? field
    if (isObject(owner) && isObject(owner.properties)) {
      const allowed = Object.keys(owner.properties)
      if (allowed.length) expectation = 'must NOT have additional properties (allowed: ' + choices(allowed, 16) + ')'
    }
  }
  if (error.keyword === 'type' && error.params.type === 'object' && isObject(field) && Array.isArray(field.required) && field.required.length)
    expectation = 'expected a JSON object with required fields: ' + choices(field.required)
  return (path + ' ' + expectation).slice(0, diagnosticText.maxLength).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
}
