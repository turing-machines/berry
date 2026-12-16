import {isObject} from '../../../utils/object.ts'
import {activeSessionStatuses} from './activity.ts'
export {activeSessionStatuses} from './activity.ts'
import {SessionRefused} from '../session-refused.ts'
import {InvalidCallInput} from '../../linking/invalid-call-input.ts'
import type {JournalHead} from '../../history/store.ts'
import {addressSchema, nameSchema} from '../../history/name.ts'
import {outcomeSchema} from '../outcome.ts'

export const forkModes = ['continue', 'call'] as const
export const sessionTitleSchema = {type: 'string', minLength: 1, maxLength: 120} as const

// A name is a bounded, single-line projection. Structured input can be private
// application data and has no runtime-defined text representation.
export function sessionTitle(value: unknown, explicit: true): string
export function sessionTitle(value: unknown): string | undefined
export function sessionTitle(value: unknown, explicit = false): string | undefined {
  let text = '', length = 0, space = false
  for (const char of typeof value === 'string' ? value : '') {
    if (/[\s\p{Cc}]/u.test(char)) {space = length > 0; continue}
    length += space ? 2 : 1
    if (length > sessionTitleSchema.maxLength) {
      if (explicit) throw new InvalidCallInput('Session title exceeds ' + sessionTitleSchema.maxLength + ' characters.')
      break
    }
    text += space ? ' ' + char : char
    space = false
  }
  if (explicit && !text) throw new InvalidCallInput('Supply a nonempty session title.')
  return text || undefined
}

export function checkExpectedTitle(current: unknown, expected: string | null | undefined) {
  if (expected !== undefined && (current ?? null) !== expected) throw new SessionRefused('Session title changed', 'REQUEST_CONFLICT')
}

export type SessionSummary = JournalHead & Readonly<{persist: boolean; agent?: string}>

const timestamp = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER} as const
export const sessionSummarySchema = {type: 'object', additionalProperties: false,
  required: ['id', 'status', 'revision', 'generation', 'persist', 'createdAt', 'updatedAt'], properties: {
    id: {type: 'string', minLength: 1}, status: {enum: [...activeSessionStatuses, ...outcomeSchema.properties.status.enum]},
    createdAt: timestamp, updatedAt: {anyOf: [timestamp, {type: 'null'}]}, persist: {type: 'boolean'},
    revision: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER}, generation: {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER},
    title: sessionTitleSchema, binding: {type: 'string', minLength: 1}, agent: {type: 'string', minLength: 1},
  }} as const

export type SessionBudget = Readonly<{limit: number; used: number; remaining: number}>
export type SessionUsage = Readonly<{inputTokens: number; outputTokens: number; cachedTokens: number; lastInputTokens: number; lastInputCapacity?: number}>

const nonnegInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function isSessionUsage(value: unknown): value is SessionUsage {
  if (!isObject(value)) return false
  return nonnegInt(value.inputTokens) && nonnegInt(value.outputTokens)
    && nonnegInt(value.cachedTokens) && nonnegInt(value.lastInputTokens)
    && (value.lastInputCapacity === undefined || nonnegInt(value.lastInputCapacity))
}

const nonneg = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER} as const
// Call observations can carry additional execution diagnostics. All readers
// share the session summary and identify the primary call by its object ID.
export const sessionObservationSchema = {...sessionSummarySchema, required: [...sessionSummarySchema.required, 'call'],
  properties: {...sessionSummarySchema.properties,
    recordWorkspace: {const: true},
    origin: {type: 'object', additionalProperties: false, required: ['session', 'position', 'revision', 'call', 'mode'],
      properties: {session: nameSchema, position: {type: 'string', minLength: 1}, revision: {type: 'integer', minimum: 1},
        call: addressSchema, mode: {enum: forkModes}, allowEffects: {const: true}}},
    budget: {type: 'object', additionalProperties: false, required: ['limit', 'used', 'remaining'],
      properties: {limit: nonneg, used: nonneg, remaining: nonneg}},
    usage: {type: 'object', additionalProperties: false, required: ['inputTokens', 'outputTokens', 'cachedTokens', 'lastInputTokens'],
      properties: {inputTokens: nonneg, outputTokens: nonneg, cachedTokens: nonneg, lastInputTokens: nonneg, lastInputCapacity: nonneg}},
    call: {type: 'object', required: ['id', 'createdAt'],
      properties: {id: addressSchema, createdAt: timestamp, phase: nameSchema, outcome: {anyOf: [outcomeSchema, {type: 'null'}]}}}} } as const
