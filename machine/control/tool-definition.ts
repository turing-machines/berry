import { encode, type Json } from '../history/value.ts'

export type Schema = Readonly<{
  type: 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'array' | 'object'
  description?: string
  enum?: readonly Json[]
  properties?: Readonly<Record<string, Schema>>
  required?: readonly string[]
  additionalProperties?: boolean
  items?: Schema
  minimum?: number
  maximum?: number
}>

export type ToolDefinition = Readonly<{
  name: string
  description: string
  input?: Schema
  output?: Schema
}>

export function validateDefinition(definition: ToolDefinition): void {
  encode(definition)
  if (typeof definition.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(definition.name) || typeof definition.description !== 'string') {
    throw new Error('Invalid tool definition')
  }
  if (Object.keys(definition).some(key => !['name', 'description', 'input', 'output'].includes(key))) {
    throw new Error('Unsupported tool definition field')
  }
  if (definition.input !== undefined) validateSchema(definition.input)
  if (definition.output !== undefined) validateSchema(definition.output)
}

export function validateSchema(schema: Schema): void {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)
    || !['string', 'number', 'integer', 'boolean', 'null', 'array', 'object'].includes(schema.type)) {
    throw new Error('Unsupported schema type')
  }
  const allowed = ['type', 'description', 'enum', ...(schema.type === 'object'
    ? ['properties', 'required', 'additionalProperties'] : schema.type === 'array' ? ['items']
      : ['number', 'integer'].includes(schema.type) ? ['minimum', 'maximum'] : [])]
  if (Object.keys(schema).some(key => !allowed.includes(key))) throw new Error('Unsupported schema keyword')
  if (schema.description !== undefined && typeof schema.description !== 'string') throw new Error('Invalid schema description')
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) throw new Error('Invalid schema enum')
  if ([schema.minimum, schema.maximum].some(bound => bound !== undefined && (typeof bound !== 'number' || !Number.isFinite(bound)))
    || (schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum)) throw new Error('Invalid numeric bounds')
  if (schema.type === 'array') {
    if (!schema.items) throw new Error('Array schema requires items')
    validateSchema(schema.items)
  }
  if (schema.type === 'object') {
    if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
      throw new Error('Invalid additionalProperties')
    }
    if (schema.properties !== undefined && (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties))) {
      throw new Error('Invalid schema properties')
    }
    for (const child of Object.values(schema.properties ?? {})) validateSchema(child)
    if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(key => typeof key !== 'string')
      || new Set(schema.required).size !== schema.required.length)) throw new Error('Invalid required fields')
  }
}

export function validateValue(value: unknown, schema: Schema, path = '$'): void {
  if (schema.enum && !schema.enum.some(candidate => encode(candidate) === encode(value))) throw new Error(`${path}: invalid enum value`)
  const valid = schema.type === 'null' ? value === null
    : schema.type === 'array' ? Array.isArray(value)
    : schema.type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
    : schema.type === 'integer' ? typeof value === 'number' && Number.isSafeInteger(value)
    : schema.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
    : typeof value === schema.type
  if (!valid) throw new Error(`${path}: expected ${schema.type}`)
  if (typeof value === 'number' && (schema.minimum !== undefined && value < schema.minimum
    || schema.maximum !== undefined && value > schema.maximum)) throw new Error(`${path}: outside numeric bounds`)
  if (schema.type === 'array') (value as readonly unknown[]).forEach((item, i) => validateValue(item, schema.items!, `${path}[${i}]`))
  if (schema.type === 'object') {
    const object = value as Record<string, unknown>
    for (const key of schema.required ?? []) if (!Object.hasOwn(object, key)) throw new Error(`${path}: missing ${key}`)
    for (const [key, item] of Object.entries(object)) {
      const child = Object.hasOwn(schema.properties ?? {}, key) ? schema.properties![key] : undefined
      if (child) validateValue(item, child, `${path}.${key}`)
      else if (schema.additionalProperties === false) throw new Error(`${path}: unexpected ${key}`)
    }
  }
}

export function validateInput(definition: ToolDefinition, args: unknown): void {
  if (args !== undefined) encode(args)
  if (definition.input) validateValue(args, definition.input)
  else if (args !== undefined && typeof args !== 'string') throw new Error('Default input is optional text')
}

export function validateOutput(definition: ToolDefinition, value: unknown): void {
  encode(value)
  validateValue(value, definition.output ?? { type: 'string' })
}
