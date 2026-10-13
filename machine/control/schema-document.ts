import {Ajv2020} from 'ajv/dist/2020.js'
import {Ajv} from 'ajv'
import {fullFormats} from 'ajv-formats/dist/formats.js'
import {isObject} from '../../utils/object.ts'

// Protocol documents have their own reference namespace. No resolution against
// History, remote URLs, coercion, defaults or removal of extra values is allowed.
const validators = new Map<string, (value: unknown) => string | null>()
let bytes = 0
export function schemaDocument<T extends {readonly document?: string}>(schema: T): T {
  if (schema.document === undefined) return schema
  if (schema.document.length > 1048576) throw new Error('Schema document exceeds 1 MiB')
  const value: unknown = JSON.parse(schema.document)
  if (!isObject(value)) throw new Error('Schema document must be an object')
  return value as T
}
export function documentValidator(document: string): (value: unknown) => string | null {
  const known = validators.get(document)
  if (known) return known
  const schema = schemaDocument({document}) as Record<string, unknown>
  // Foreign documents may carry extension annotations. Keep schema syntax and
  // known constraints enforced without treating every unknown keyword as a
  // new assertion. Unknown dialects and unresolved references still refuse.
  const options = {strict: false, strictNumbers: true, addUsedSchema: false}
  const ajv = schema.$schema === undefined || schema.$schema === 'https://json-schema.org/draft/2020-12/schema'
    ? new Ajv2020(options) : schema.$schema === 'http://json-schema.org/draft-07/schema#' ? new Ajv(options) : undefined
  if (!ajv) throw new Error('Supported schema documents are JSON Schema 2020-12 and draft-07')
  for (const [name, format] of Object.entries(fullFormats)) ajv.addFormat(name, format)
  const validate = ajv.compile(schema)
  if ('$async' in validate && validate.$async) throw new Error('Asynchronous schema validation is unsupported')
  const check = (value: unknown) => validate(value) ? null : ajv.errorsText(validate.errors)
  while (validators.size >= 128 || bytes + document.length > 8 * 1048576) {
    const first = validators.keys().next().value!
    bytes -= first.length; validators.delete(first)
  }
  validators.set(document, check); bytes += document.length
  return check
}
