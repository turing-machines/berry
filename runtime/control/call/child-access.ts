import type {Value} from '../../memory/value.ts'
import {Contract, type Schema} from '../../linking/contract.ts'
import {InvalidCallInput} from '../../linking/invalid-call-input.ts'
import {addressSchema, name, nameSchema} from '../../history/name.ts'
import {scopedName} from '../../history/scoped-name.ts'

export type StateCapability = Readonly<{namespace: string; writable: boolean}>
export type StateAccess = Readonly<{scope?: string | readonly string[]; readOnly?: true}>
type ForkAccess = Readonly<{call: string; turns?: number; mode?: 'exact' | 'portable'}>

// Omitted limits inherit; supplied limits can only narrow the parent's access.
// Timeout is milliseconds from admission, capped by the inherited deadline.
// `config` supplies routine-scoped configuration overrides validated by the target;
// `deny` revokes permissions monotonically; `state` narrows the State namespace;
// `fork` initializes a generation Call from an owned snapshot.
export type ChildAccess = Readonly<{
  caller?: true
  permissions?: readonly string[]
  deny?: readonly string[]
  calls?: number
  deadline?: number
  timeout?: number
  state?: StateAccess
  fork?: ForkAccess
  config?: Readonly<Record<string, Value>>
}>

const positiveInt = {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER} as const

const stateAccessSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    scope: {oneOf: [nameSchema, {type: 'array', minItems: 1, maxItems: 16, items: nameSchema}]},
    readOnly: {const: true},
  },
} satisfies Schema

const forkAccessSchema = {
  type: 'object', additionalProperties: false, required: ['call'],
  properties: {
    call: addressSchema,
    turns: positiveInt,
    mode: {enum: ['exact', 'portable']},
  },
} satisfies Schema

export const threadSpawnAccessSchema = {type: 'object', additionalProperties: false, properties: {
  caller: {const: true}, permissions: {type: 'array', items: {type: 'string'}},
  calls: positiveInt,
  deadline: {type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER},
  timeout: positiveInt,
  config: {type: 'object'},
}} satisfies Schema

export const childAccessSchema = {type: 'object', additionalProperties: false, properties: {
  ...threadSpawnAccessSchema.properties,
  deny: {type: 'array', items: {type: 'string', minLength: 1}},
  state: stateAccessSchema,
  fork: forkAccessSchema,
}} satisfies Schema

const contract = new Contract({input: childAccessSchema}, 8192)

// Decode captured data before applying delegation. Malformed or unknown fields
// must not quietly become an omitted constraint. Admission owns narrowing.
export function readChildAccess(value: Value): ChildAccess {
  try {contract.input(value)}
  catch (error) {
    if (error instanceof InvalidCallInput)
      throw new InvalidCallInput(error.message.replace(/^Invalid call input:/, 'Invalid call input (access):'), {cause: error})
    throw error
  }
  return value as ChildAccess
}

function scopeSegments(scope?: string | readonly string[]): readonly string[] {
  if (scope === undefined) return []
  return typeof scope === 'string' ? [scope] : scope
}

// State delegation is strictly monotonic: a child can descend into a content-addressed
// sub-namespace path and/or drop write authority, never escape upward or escalate to writable.
export function narrowState(parent: StateCapability, requested?: StateAccess): StateCapability {
  if (!requested) return parent
  let namespace = parent.namespace
  for (const segment of scopeSegments(requested.scope)) namespace = scopedName(namespace, name(segment))
  const writable = parent.writable && !requested.readOnly
  return Object.freeze({namespace, writable})
}
