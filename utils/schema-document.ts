import {Ajv2020} from 'ajv/dist/2020.js'
import {Ajv} from 'ajv'
import {schemaDiagnostic} from './schema-diagnostic.ts'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {isObject} from './object.ts'
import type {Value} from '../runtime/memory/value.ts'
import {readJsonText} from './json-text.ts'
import {mapSchema} from './json-schema.ts'

// Only schema nodes carry annotations. A field named description in an
// operand, e.g. under const or enum, is part of the constraint.
export function schemaConstraints(schema: Value): Value {
  return mapSchema(schema, node => {delete node.description})
}

// Protocol documents have their own reference namespace. No resolution against
// History, remote URLs, coercion, defaults or removal of extra values is allowed.
type Validator = ((value: unknown) => string | null) & {read(value: Value): {value: Value; error: string | null}}
const validators = new Map<string, Validator>()
const dialects = new Map<typeof Ajv | typeof Ajv2020, Ajv | Ajv2020>()
let bytes = 0
export function schemaDocument<T extends {readonly document?: string}>(schema: T): T {
  if (schema.document === undefined) return schema
  if (schema.document.length > 1048576) throw new Error('Schema document exceeds 1 MiB')
  const value: unknown = JSON.parse(schema.document)
  if (!isObject(value)) throw new Error('Schema document must be an object')
  return value as T
}
export function documentValidator(document: string, strictSchema = false): Validator {
  // Authored execution contracts reject unknown assertions. Protocol documents
  // permit extension annotations; their cached validators cannot cross policies.
  const key = `${strictSchema ? 'strict' : 'document'}:${document}`
  const known = validators.get(key)
  if (known) return known
  const schema = schemaDocument({document}) as Record<string, unknown>
  // Foreign documents may carry extension annotations. Keep schema syntax and
  // known constraints enforced without treating every unknown keyword as a
  // new assertion. Unknown dialects and unresolved references still refuse.
  // Each document gets its own Ajv instance. Register its root so anonymous
  // recursive references resolve, without sharing a namespace across documents.
  const Dialect = schema.$schema === undefined || schema.$schema === 'https://json-schema.org/draft/2020-12/schema'
    ? Ajv2020 : schema.$schema === 'http://json-schema.org/draft-07/schema#' ? Ajv : undefined
  if (!Dialect) throw new Error('Supported schema documents are JSON Schema 2020-12 and draft-07')
  // Only the dialect's own meta-schema is shared. Compile it once, while each
  // document retains a private namespace for its IDs, anchors and references.
  const options = {strict: false, strictNumbers: true, logger: false as const, formats: fullFormats}
  let dialect = dialects.get(Dialect)
  if (!dialect) {
    dialect = new Dialect(options)
    dialects.set(Dialect, dialect)
  }
  dialect.validateSchema(schema, true)
  const ajv = new Dialect({...options, strictSchema, validateSchema: false})
  const validate = ajv.compile(schema)
  if ('$async' in validate && validate.$async) throw new Error('Asynchronous schema validation is unsupported')
  const problem = () => schemaDiagnostic(schema, validate.errors)
  const check = Object.assign((value: unknown) => validate(value) ? null : problem(), {
    read(original: Value) {
      if (validate(original)) return {value: original, error: null}
      let candidate: Value = original
      // The strict validator identifies the precise operand, including through local
      // references. Limit repeated passes over an untrusted, mostly invalid document.
      const decoded = new Set<string>()
      do {
        if (decoded.size >= 64) break
        const paths = new Set((validate.errors ?? [])
          .filter(error => ['type', 'enum', 'const'].includes(error.keyword))
          .map(error => error.instancePath))
        let replacement: {path: string; value: Value} | undefined
        for (const path of paths) {
          if (decoded.has(path)) continue
          const keys = path === '' ? [] : path.slice(1).split('/').map(key => key.replace(/~1/g, '/').replace(/~0/g, '~'))
          const value = decodeAt(candidate, keys, 0)
          if (value === candidate) continue
          // Alternative schemas suggesting different interpretations need correction
          // from the caller. Branch order must never decide which data to change.
          if (replacement) return {value: original, error: problem()}
          replacement = {path, value}
        }
        if (!replacement) break
        candidate = replacement.value
        decoded.add(replacement.path)
      } while (!validate(candidate))
      const error = validate.errors?.length ? problem() : null
      return error ? {value: original, error} : {value: candidate, error: null}
    },
  })
  while (validators.size >= 128 || bytes + key.length > 8 * 1048576) {
    const first = validators.keys().next().value!
    bytes -= first.length; validators.delete(first)
  }
  validators.set(key, check); bytes += key.length
  return check
}

// Replace only a rejected string. Data already accepted by the schema retains
// its type and identity. An unsuccessful read leaves the complete input intact.
function decodeAt(value: Value, path: readonly string[], index: number): Value {
  if (index === path.length) {
    if (typeof value !== 'string') return value
    try {
      const decoded = readJsonText(value)
      return typeof decoded === 'string' ? value : decoded
    } catch {return value}
  }
  const key = path[index]!
  if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return value
  if (Array.isArray(value)) {
    const at = Number(key), child = value[at] as Value
    const item = decodeAt(child, path, index + 1)
    return item === child ? value : value.with(at, item)
  }
  const fields = value as Readonly<Record<string, Value>>, child = fields[key]!
  const item = decodeAt(child, path, index + 1)
  return item === child ? value : {...fields, [key]: item}
}
