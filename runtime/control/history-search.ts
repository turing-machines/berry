import {nameSchema as session} from '../history/name.ts'
import {Content} from '../memory/content.ts'
import {historyPageSchema, historyPositionSchema, type HistorySource} from './history-page.ts'
import {searchEntries} from './access.ts'
import {Contract} from '../linking/contract.ts'

const revision = historyPageSchema.properties.revision
const maxSources = 8, maxMatches = 50
const id = searchEntries.tool
export const historySearchOperation = {id, requirement: new Content({kind: id}, 1024),
  description: 'Find matching text in explicitly selected retained sessions. Open a match with history_read_entries using its session as sessionId and its position as from.',
  input: {type: 'object', additionalProperties: false, required: ['sessionIds', 'query'], properties: {
    sessionIds: {type: 'array', uniqueItems: true, minItems: 1, maxItems: maxSources, items: session},
    query: {type: 'string', minLength: 1, maxLength: 256}, limit: {type: 'integer', minimum: 1, maximum: maxMatches}}},
  output: {type: 'object', required: ['matches', 'coverage'], additionalProperties: false, properties: {
    matches: {type: 'array', maxItems: maxMatches, items: {type: 'object', additionalProperties: false, required: ['session', 'position', 'excerpt'],
      properties: {session, position: historyPositionSchema, excerpt: {type: 'string', minLength: 1, maxLength: 512}}}},
    coverage: {type: 'array', maxItems: maxSources, items: {type: 'object', additionalProperties: false, required: ['session', 'revision', 'indexedThrough'],
      properties: {session, revision, indexedThrough: {anyOf: [revision, {type: 'null'}]}}}}}}} as const

export const defaultSearchLimit = 10
export type SearchQuery = Readonly<{sessionIds: readonly string[]; query: string; limit?: number}>
export type SearchResult = Readonly<{matches: readonly Readonly<{session: string; position: string; excerpt: string}>[];
  coverage: readonly Readonly<{session: string; revision: number; indexedThrough: number | null}>[]}>
export type HistorySearch = (source: HistorySource, query: SearchQuery, signal: AbortSignal) => Promise<SearchResult>
export const searchContract = new Contract(historySearchOperation, 8192)
