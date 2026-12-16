import {admissionFields, configureSession, deleteSession, renameSession, sendSession, startSession, stopSession, waitSession} from './access.ts'
import {receiptSchema} from '../history/receipt.ts'
import {addressSchema as address, nameSchema as name} from '../history/name.ts'
import {Content} from '../memory/content.ts'
import {operationSchema, type Schema} from '../linking/contract.ts'
import {outcomeSchema} from './outcome.ts'
import {sessionSummarySchema} from './session/summary.ts'
import {childAccessSchema, threadSpawnAccessSchema} from './call/child-access.ts'
import {readInputId, writeOutputId} from '../io/connection.ts'
import {threadExposure} from './thread.ts'
import {messageSchema} from '../io/message.ts'

const binding = {...name, description: 'Use the exact local binding ID from the target tool’s description. The runtime assigns the new execution its own ID.'} as const
const names = {type: 'array', uniqueItems: true, maxItems: 256, items: name} as const
const mode = {enum: ['status', 'output', 'wait'], description:
  'status (default) returns the current state immediately. output receives the next output and may block. wait joins the target and blocks until it finishes. Supply any input the target needs before joining it.'} as const
export type ReadMode = typeof mode.enum[number]
const object = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema =>
  ({type: 'object', properties, required, additionalProperties: false})
const empty = {type: 'null'} as const
const nullableAddress = {anyOf: [address, empty]} as const
const outcome = {anyOf: [outcomeSchema, empty]} as const
const observation = {oneOf: [messageSchema, object({call: address, thread: address, status: name, current: nullableAddress, outcome})]}
const nonneg = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER} as const
function operation<const Id extends string>(id: Id, description: string, properties: Record<string, Schema>, required: string[], output: Schema = empty) {
  return {id, description, input: object(properties, required), output, requirement: new Content({kind: id}, 1024)}
}

export const readInput = operation(readInputId, 'Read the next message from the invoking routine’s input. End of input returns done.', {}, [], messageSchema)
export const writeOutput = operation(writeOutputId, 'Write a value to the invoking routine’s output.', {value: {
  anyOf: ['object', 'array', 'string', 'number', 'boolean', 'null'].map(type => ({type})),
  description: 'Supply the actual JSON value. Objects and arrays are structured data.',
}}, ['value'])

// A target is a name in the invoking routine's captured imports. The engine
// admits the original input and authority together, before publishing an ID.
export const executionOperations = [
  operation(startSession.tool, 'Start a separate session for a permitted routine. Omit binding to run this routine. Reserve calls from the current allowance.', {
    binding, input: {}, title: sessionSummarySchema.properties.title, calls: childAccessSchema.properties.calls, permissions: names, persist: sessionSummarySchema.properties.persist}, ['input', 'calls'], object({...admissionFields, thread: address})),
  operation(configureSession.tool, 'Change the model or settings for subsequent generations of one authorized session. Omit slot for the primary model. Use model:null to reset.', {
    sessionId: name, slot: name, model: {anyOf: [object({provider: name, model: name}, ['model']), empty]},
    config: {type: 'object', description: 'Model settings such as effort.'},
  }, ['sessionId'], {type: 'object'}),
  operation(stopSession.tool, 'Stop this session or a session started by the calling routine, including its owned work.', {sessionId: name}, ['sessionId']),
  operation(deleteSession.tool, 'Delete a saved session in your authorized scope. Cannot delete the calling session itself.', {sessionId: name}, ['sessionId']),
  operation(sendSession.tool, 'Deliver one input message to an authorized session.', {sessionId: name, value: {}}, ['sessionId', 'value'], receiptSchema),
  operation(renameSession.tool, 'Set the title of this session or an authorized session in your scope.', {
    sessionId: name, title: sessionSummarySchema.properties.title,
    expected: {type: ['string', 'null'], description: 'Rename only if the stored title matches this text after the same normalization used to name a session from its input. Null expects an unnamed session.'},
  }, ['sessionId', 'title'], object({title: sessionSummarySchema.properties.title})),
  operation(waitSession.tool, 'Wait for an authorized session to finish or settle. Omit afterRevision to wait in one call; use until: "settled" to also wake when an interactive session finishes its turn and returns to waiting-for-input.', {
    sessionId: name,
    afterRevision: {...nonneg, description: 'Omit to wait until the target finishes or settles. Supply a revision only to require progress past that revision.'},
    until: {enum: ['terminal', 'settled'], description: '"terminal" (default) waits for a terminal outcome; "settled" also wakes once an interactive session finishes work and enters waiting-for-input.'},
  }, ['sessionId'], object({sessionId: name, revision: nonneg, status: name, outcome})),
  operation('thread_spawn', 'Start a child thread with a declared tool name and optional narrower access. Omit routine to run the calling routine.', {
    routine: {type: 'string', minLength: 1, description: 'Tool name to invoke on the child thread.'},
    input: {},
    access: threadSpawnAccessSchema,
  }, ['input'], object({thread: address, call: address})),
  operation('thread_publish', 'Publish an owned child thread to this session’s interfaces. Select output for observation or duplex to also permit sending messages.', {thread: address, expose: threadExposure}, ['thread', 'expose']),
  operation('thread_read', 'Observe an owned thread. Read status, receive the next output, or wait for its outcome.', {thread: address, mode}, ['thread'], observation),
  operation('thread_send', 'Queue one input for an owned thread or the primary thread of a session granted for delivery.', {thread: address, value: {}}, ['thread', 'value'], receiptSchema),
  operation('thread_interrupt', 'Interrupt the specified current call of an owned thread.', {thread: address, call: address}, ['thread', 'call']),
  operation('thread_close', 'Close an owned child thread and its work.', {thread: address}, ['thread']),
  operation('call_read', 'Observe an owned tool call. Read status, receive the next output, or wait for its outcome.', {call: address, mode}, ['call'], observation),
  operation('call_send', 'Deliver one input to an owned tool call.', {call: address, value: {}}, ['call', 'value'], receiptSchema),
  operation('call_cancel', 'Request cancellation of an owned tool call.', {call: address}, ['call']),
  readInput,
  writeOutput,
  operation('timer_delay', 'Wait for the given number of milliseconds on the runtime clock.', {ms: {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER}}, ['ms']),
  operation('operation_list', 'Describe the permitted operations of this routine, optionally selecting specific names.', {bindings: names}, [], {type: 'array', items: operationSchema}),
] as const
export type ExecutionOperation = typeof executionOperations[number]['id']
