import {addressSchema, nameSchema as name} from '../history/name.ts'
import {listSessions, readEntries, readSession, readValue} from './access.ts'
import {Content} from '../memory/content.ts'
import {referenceSchema} from '../memory/reference.ts'
import {sessionQuerySchema, sessionPageSchema} from './session-page.ts'
import {sessionObservationSchema} from './session/summary.ts'
import {historySearchOperation} from './history-search.ts'
import {contentQuerySchema, historyQuerySchema, historyPageSchema} from './history-page.ts'

const observed = {...sessionObservationSchema.properties, thread: addressSchema,
  model: {type: 'object', additionalProperties: false, required: ['provider', 'model'], properties: {provider: name, model: name}},
  config: {type: 'object'}} as const

// These operations use the caller's delegated access to sessions, history and content.
const operations = [
  {id: listSessions.tool, description: 'List authorized sessions. idPrefix starts at the first character of the full id, including sha256: for digest IDs. bindings accepts local session_start names or exact session bindings, including installed package names. Use the full id as sessionId.', input: sessionQuerySchema, output: sessionPageSchema},
  {id: readSession.tool, description: 'Observe the primary thread, selected model, configuration and outcome of an authorized session. Omit sessionId for the current session.',
    input: {type: 'object', additionalProperties: false, properties: {sessionId: name}, required: []},
    output: {type: 'object', additionalProperties: false, properties: observed, required: [...sessionObservationSchema.required, 'thread']}},
  {id: readEntries.tool, description: 'Read a bounded page of retained exchange from one authorized session.', input: historyQuerySchema, output: historyPageSchema},
  {id: readValue.tool, description: 'Read content published at an authorized history position.', input: contentQuerySchema, output: {}},
  {id: 'content_read', description: 'Read an explicitly delegated immutable value.',
    input: {type: 'object', required: ['operand'], additionalProperties: false, properties: {operand: referenceSchema}}, output: {}},
  {id: 'content_retain', description: 'Retain an immutable value in the current Call scope.',
    input: {type: 'object', required: ['value'], additionalProperties: false, properties: {value: {}}}, output: referenceSchema},
] as const

export const accessOperations = [
  ...operations.map(operation => ({...operation, requirement: new Content({kind: operation.id}, 1024)})),
  historySearchOperation,
]
