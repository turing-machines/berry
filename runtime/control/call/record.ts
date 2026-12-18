import type {Retain} from '../../history/journal.ts'
import type {Frame} from '../../history/store.ts'
import {readConnection} from '../../io/connection.ts'
import {Content} from '../../memory/content.ts'
import {isDigest} from '../../memory/reference.ts'
import {readOperands, type Operands} from '../../memory/operands.ts'
import {capture, type Value} from '../../memory/value.ts'
import {dehydratePosition, isCallInputEncoding, ownsModelTurns, type CallInputEncoding, type CallOutcomeLookup} from '../../models/turn-refs.ts'
import {readTimer} from '../../time/timer.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {readChildAccess, type ChildAccess} from './child-access.ts'
import {readOutcome, type Outcome} from '../outcome.ts'
import {canRetry, isRetryNotice, type Retry} from './notices.ts'
import {checkInterruptible, readReadiness, readWaitingCalls, type Suspended} from './suspension.ts'

export type CallState<Position = Content> = Readonly<{
  id: string
  parent: string | null
  createdAt: number
  endedAt?: number
  admittedRevision: number
  outcomeRevision?: number
  issuer?: string
  callerPosition?: Content
  snapshot?: Content
  fork?: Content
  background: boolean
  tool?: true
  toolName?: string
  internal?: true
  binding: string
  linkage?: string
  input: string
  inputEncoding?: CallInputEncoding
  operands: Operands
  readRefs?: readonly string[]
  admissionInput?: number
  activeInput?: number
  delegatedCalls?: number
  retry?: Retry
  admissionWaits?: number
  phase: 'ready' | 'running' | 'waiting'
  suspension: Suspended<Position> | null
  outcome: Outcome | null
  evidence: Outcome | null
  cancellation: 'cancelled' | 'deadline' | null
  release: 'pending' | 'released' | 'failed'
  error: string | null
  cleanup: string | null
}>

export type CallObservation = Pick<CallState, 'id' | 'createdAt' | 'binding' | 'phase' | 'outcome' | 'evidence'
  | 'cancellation' | 'release' | 'error' | 'cleanup'> & Readonly<{suspension: Pick<Suspended, 'wait'> | null}>

type SavedOutcome = Readonly<{status: Outcome['status']; value: string}>
export type CallRecord<Position = string, Result = SavedOutcome> = Omit<CallState<Position>, 'callerPosition' | 'snapshot' | 'fork' | 'outcome' | 'evidence'> & Readonly<{
  callerPosition?: Position
  snapshot?: Position
  fork?: Position
  outcome: Result | null
  evidence: Result | null
  retainsResource?: boolean
  thread: string
  deadline: number
  access: ChildAccess
  timerSequence: number
}>
export type CallCustody = Pick<CallRecord, 'id' | 'parent' | 'thread' | 'binding' | 'linkage' | 'retainsResource'
  | 'phase' | 'release' | 'input' | 'outcome' | 'evidence'>

export function callCheckpointBytes(valueBytes: number): number {return valueBytes * 4 + 8192}

export function callStatus(state: Pick<CallObservation, 'outcome' | 'phase' | 'suspension' | 'cancellation'>): string {
  const wait = state.suspension?.wait
  return state.outcome?.status ?? (state.phase === 'waiting' && !state.cancellation && (
    wait?.operation === 'io.read' && !wait.message
    || wait?.operation === 'ready' && wait.selected === null && wait.choices.some(choice => choice.operation === 'io.read')
  ) ? 'waiting-for-input' : state.phase)
}

// A change writes only this Call's next version.
// Growing trajectories (turns[], tools, instructions) are dehydrated into
// references to their owning Calls/blobs so nothing is ever duplicated.
export function encodeCallFrame(
  state: CallState,
  header: Pick<CallRecord, 'retainsResource' | 'thread' | 'deadline' | 'access' | 'timerSequence'> & {
    imports: Readonly<Record<string, string>>; parentImports: Readonly<Record<string, string>> | undefined},
  retain: Retain,
  byteLimit: number,
  lookup: CallOutcomeLookup,
): Frame {
  const retainValue = (value: Value) => retain({value})
  const position = (item: Content, owner: typeof header.parentImports) => {
    if (!ownsModelTurns(owner)) return retain(item)
    const value = dehydratePosition(item.value, lookup, retainValue)
    return value === item.value ? retain(item) : retainValue(value)
  }
  const outcome = (item: Outcome) => ({status: item.status, value: retain(item)})
  const body: Record<string, unknown> = {
    id: state.id,
    parent: state.parent,
    thread: header.thread,
    binding: state.binding,
    createdAt: state.createdAt,
    admittedRevision: state.admittedRevision,
    deadline: header.deadline,
    input: state.input,
    ...(state.inputEncoding !== undefined && {inputEncoding: state.inputEncoding}),
    phase: state.phase,
    release: state.release,
    ...(state.background && {background: true}),
    ...(Object.keys(header.access).length > 0 && {access: header.access}),
    ...(header.retainsResource && {retainsResource: true}),
    ...(state.linkage !== undefined && {linkage: state.linkage}),
    ...(state.issuer !== undefined && {issuer: state.issuer}),
    ...(state.tool && {tool: true}),
    ...(state.toolName !== undefined && {toolName: state.toolName}),
    ...(state.internal && {internal: true}),
    ...(state.admissionInput !== undefined && {admissionInput: state.admissionInput}),
    ...(state.callerPosition && {callerPosition: position(state.callerPosition, header.parentImports)}),
    ...(state.fork && {fork: position(state.fork, header.imports)}),
    ...(state.snapshot && {snapshot: position(state.snapshot, header.imports)}),
  }
  if (state.readRefs && !state.outcome) body.readRefs = state.readRefs
  if (state.suspension) body.suspension = {...state.suspension, continuation: position(state.suspension.continuation, header.imports)}
  if (state.outcome) body.outcome = outcome(state.outcome)
  if (state.outcomeRevision !== undefined) body.outcomeRevision = state.outcomeRevision
  if (state.endedAt !== undefined) body.endedAt = state.endedAt
  if (state.evidence) body.evidence = outcome(state.evidence)
  if (state.cancellation !== null) body.cancellation = state.cancellation
  if (state.error !== null) body.error = state.error
  if (state.cleanup !== null) body.cleanup = state.cleanup
  if (Object.keys(state.operands).length > 0) body.operands = state.operands
  if (state.activeInput !== undefined) body.activeInput = state.activeInput
  if (state.delegatedCalls !== undefined) body.delegatedCalls = state.delegatedCalls
  if (state.retry !== undefined) body.retry = state.retry
  if (state.admissionWaits !== undefined) body.admissionWaits = state.admissionWaits
  if (header.timerSequence > 0) body.timerSequence = header.timerSequence
  const frame = new Content(body, callCheckpointBytes(byteLimit))
  return {entity: 'call', id: state.id, status: callStatus(state), deadline: header.deadline, content: frame}
}

export function savedCallOutcome(outcome: SavedOutcome | null, values: ReadonlyMap<string, Content>): Outcome | null {
  return outcome && {status: outcome.status, value: values.get(outcome.value)!.value}
}

export function decodeCallFrame(frame: Frame, byteLimit: number): CallRecord {
  const record = readCallRecord(frame.id, frame.content, byteLimit)
  if (frame.entity !== 'call' || frame.status !== callStatus(record) || frame.deadline !== record.deadline)
    throw new Error('Retained Call projection differs from its body')
  return record
}

export function readCallCustody(id: string, content: Content): CallCustody {
  const raw = content.value
  if (!isObject(raw)) throw new Error('Invalid retained Call custody')
  const record = {
    ...raw,
    retainsResource: raw.retainsResource ?? false,
    outcome: raw.outcome ?? null,
    evidence: raw.evidence ?? null,
  } as unknown as CallCustody
  if (!record || typeof record !== 'object' || typeof record.id !== 'string' || record.id !== id || typeof record.thread !== 'string'
    || typeof record.binding !== 'string' || !isDigest(record.input) || record.linkage !== undefined && !isDigest(record.linkage)
    || record.retainsResource !== undefined && typeof record.retainsResource !== 'boolean'
    || record.parent !== null && typeof record.parent !== 'string'
    || !['ready', 'running', 'waiting'].includes(record.phase)
    || !['pending', 'released', 'failed'].includes(record.release)) throw new Error('Invalid retained Call custody')
  for (const outcome of [record.outcome, record.evidence]) if (outcome !== null) {
    readOutcome(outcome)
    if (!isDigest(outcome.value)) throw new Error('Invalid retained payload reference')
  }
  return record
}

export function readCallRecord(id: string, content: Content, byteLimit: number): CallRecord {
  const base = readCallCustody(id, content) as Record<string, unknown>
  const record = {
    ...base,
    background: base.background ?? false,
    access: base.access ?? {},
    operands: base.operands ?? {},
    timerSequence: base.timerSequence ?? 0,
    suspension: base.suspension ?? null,
    cancellation: base.cancellation ?? null,
    error: base.error ?? null,
    cleanup: base.cleanup ?? null,
  } as unknown as CallRecord
  if (record.inputEncoding !== undefined && !isCallInputEncoding(record.inputEncoding))
    throw new Error('Unsupported retained Call input encoding: ' + String(record.inputEncoding))
  if (record.tool !== undefined && record.tool !== true || record.internal !== undefined && record.internal !== true
    || record.toolName !== undefined && (typeof record.toolName !== 'string' || !record.toolName)
    || typeof record.background !== 'boolean' || (record.parent === null && record.background)
    || !record.access || typeof record.access !== 'object'
    || !Number.isSafeInteger(record.deadline)
    || record.delegatedCalls !== undefined && (!Number.isSafeInteger(record.delegatedCalls) || record.delegatedCalls < 0)
    || record.admissionWaits !== undefined && !record.retry
    || record.retry !== undefined && (!record.retry || !canRetry(record.retry.attempt, record.retry.at, record.deadline, record.admissionWaits)
      || record.retry.reason !== undefined && !isRetryNotice(record.retry))
    || !Number.isSafeInteger(record.timerSequence) || record.timerSequence < 0
    || ![null, 'cancelled', 'deadline'].includes(record.cancellation)) throw new Error('Invalid retained Call')
  if (!Number.isSafeInteger(record.createdAt) || record.createdAt < 0 || !Number.isSafeInteger(record.admittedRevision) || record.admittedRevision < 1
    || record.endedAt !== undefined && (!Number.isSafeInteger(record.endedAt) || record.endedAt < 0)
    || record.outcome !== null && (!Number.isSafeInteger(record.outcomeRevision) || record.outcomeRevision! < record.admittedRevision))
    throw new Error('Invalid retained Call revision')
  if (record.admissionInput !== undefined && (!Number.isSafeInteger(record.admissionInput) || record.admissionInput < 1 || record.admissionInput >= record.admittedRevision)
    || record.activeInput !== undefined && (!Number.isSafeInteger(record.activeInput) || record.activeInput <= record.admittedRevision))
    throw new Error('Invalid retained input budget revision')
  readOperands(record.operands)
  if (record.readRefs !== undefined && (!Array.isArray(record.readRefs) || !record.readRefs.every(isDigest))) throw new Error('Invalid retained read receipts')
  let suspension = record.suspension
  if (suspension) {
    const {continuation, wait} = suspension
    if (!isDigest(continuation)) throw new Error('Invalid retained continuation reference')
    if (!wait || !['ready', 'call', 'call.start', 'call.batch', 'call.wait', 'call.read', 'io.read', 'io.write', 'io.poll', 'timer.delay'].includes(wait.operation)) throw new Error('Invalid retained wait')
    if (wait.operation === 'call' || wait.operation === 'call.start') {
      if (typeof wait.id !== 'string' || !wait.id || !hasKeys(wait, ['operation', 'id'], wait.operation === 'call' ? ['io', 'interruptible'] : [])) throw new Error('Invalid retained child')
      if (wait.operation === 'call') checkInterruptible(wait)
      if (wait.operation === 'call' && wait.io !== undefined) readConnection(wait.io)
    }
    if (wait.operation === 'call.batch') {
      if (!hasKeys(wait, ['operation', 'ids'], ['wait', 'interruptible']) || !Array.isArray(wait.ids) || !wait.ids.length
        || wait.wait !== undefined && wait.wait !== 'all'
        || wait.interruptible !== undefined && wait.wait !== 'all'
        || wait.ids.some(id => typeof id !== 'string' || !id) || new Set(wait.ids).size !== wait.ids.length)
        throw new Error('Invalid retained child')
      checkInterruptible(wait)
    }
    if (wait.operation === 'ready') {
      const choices = readReadiness(wait.choices)
      if (!hasKeys(wait, ['operation', 'choices', 'selected']) || wait.selected !== null && (!Number.isSafeInteger(wait.selected)
        || wait.selected < 0 || wait.selected >= choices.length)) throw new Error('Invalid retained readiness selection')
    }
    if (wait.operation === 'call.wait') {
      const calls = readWaitingCalls(wait.calls)
      checkInterruptible(wait)
      if (!hasKeys(wait, ['operation', 'calls', 'selected'], ['interruptible', 'all'])
        || wait.all !== undefined && wait.all !== true
        || wait.selected !== null && !calls.some(call => call.id === wait.selected)) throw new Error('Invalid retained selection')
    }
    if (wait.operation === 'timer.delay') {
      const timer = readTimer(wait.timer)
      if (timer.id > record.timerSequence || record.phase === 'waiting' && timer.id !== record.timerSequence)
        throw new Error('Retained timer differs from its Call sequence')
    }
    if (wait.operation === 'io.poll' && (!Array.isArray(wait.values) || !hasKeys(wait, ['operation', 'values'])))
      throw new Error('Invalid retained input poll')
    if (wait.operation === 'io.write' && !hasKeys(wait, ['operation'])) throw new Error('Invalid retained publication')
    if (wait.operation === 'call.read' && (!hasKeys(wait, ['operation', 'id', 'message']) || typeof wait.id !== 'string' || !wait.id || !wait.message)) throw new Error('Invalid retained child output')
    if (wait.operation === 'io.read' && (!hasKeys(wait, ['operation', 'message'], ['remember'])
      || wait.remember !== undefined && (wait.remember !== true || wait.message !== null))) throw new Error('Invalid retained input wait')
    if ((wait.operation === 'io.read' || wait.operation === 'call.read') && wait.message !== null) {
      if (typeof wait.message.done !== 'boolean') throw new Error('Invalid retained input')
      suspension = Object.freeze({continuation, wait: Object.freeze({...wait, message: Object.freeze(wait.message.done
        ? {done: true} : {done: false, value: capture(wait.message.value, byteLimit)})})})
    }
  }
  if (record.phase === 'waiting' && !suspension && !record.outcome) throw new Error('Retained continuation is unavailable')
  return Object.freeze({...record, access: readChildAccess(record.access as Value), suspension})
}
