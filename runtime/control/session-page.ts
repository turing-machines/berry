import {sessionSummarySchema, type SessionSummary} from './session/summary.ts'
import {compareSessions, sessionPosition, sessionSorts, type SessionFilter, type SessionSort} from '../history/store.ts'
import {nameSchema} from '../history/name.ts'
import type {Schema} from '../linking/contract.ts'

export type SessionPage = Readonly<{items: readonly SessionSummary[]; next: string | null}>
export function compareSessionSummaries(a: SessionSummary, b: SessionSummary, sort?: SessionSort) {
  return compareSessions(sessionPosition(a, sort), sessionPosition(b, sort))
}
export type SessionQuery = Omit<SessionFilter, 'scope' | 'after'> & Readonly<{after?: string; limit?: number; persist?: boolean}>

export const pageLimit = {type: 'integer', minimum: 1, maximum: 100} as const
export const bindingPageLimit = 100
const cursor = {type: 'string', minLength: 1, maxLength: 1024} as const
export const sessionQuerySchema: Schema = {type: 'object', additionalProperties: false,
  properties: {after: cursor, limit: pageLimit, idPrefix: nameSchema, status: sessionSummarySchema.properties.status,
    bindings: {type: 'array', maxItems: bindingPageLimit, uniqueItems: true, items: {type: 'string', minLength: 1}},
    since: {...sessionSummarySchema.properties.createdAt, description: 'Include sessions created at or after this Unix time in milliseconds, in either sort order.'},
    persist: sessionSummarySchema.properties.persist, sort: {enum: sessionSorts}}}
export const sessionPageSchema = {type: 'object', required: ['items', 'next'], additionalProperties: false,
  properties: {next: {anyOf: [{type: 'null'}, cursor]},
    items: {type: 'array', maxItems: pageLimit.maximum, items: sessionSummarySchema}},
  if: {properties: {next: {type: 'string'}}}, then: {properties: {items: {minItems: 1}}}} as const satisfies Schema
