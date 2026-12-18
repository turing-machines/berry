import {captureWithSize, checkValueBytes, jsonBytes, valueByteLimit} from '../../memory/value.ts'
import {name} from '../../history/name.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import type {Content} from '../../memory/content.ts'
import type {Value} from '../../memory/value.ts'
import type {Message} from '../../io/message.ts'
import {readConnection, type Connection} from '../../io/connection.ts'
import type {TimerView} from '../../time/timer.ts'
import {readChildAccess, type ChildAccess} from './child-access.ts'
import type {Outcome} from '../outcome.ts'

// The owning Call pins executable content. Only its executor interprets this
// position and working data; resumption never reruns the original entry point.
export type Continuation = Readonly<{position: string; state: Value}>

export function readContinuation(value: Value): Continuation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== 2 || !('position' in value) || !('state' in value)
    || typeof value.position !== 'string' || !value.position) throw new Error('Invalid continuation')
  return value as Continuation
}

// Positive evidence that this activation must retain its live obligations.
// Storage failures are deliberately not classified as a suspension refusal.
export class SuspensionRefused extends Error {}

type WaitingCall = Readonly<{id: string; output?: true}>

export function readWaitingCalls(value: unknown): readonly WaitingCall[] {
  if (!Array.isArray(value) || !value.length || value.some(item => !hasKeys(item, ['id'], ['output']) || typeof item.id !== 'string' || !item.id
    || item.output !== undefined && item.output !== true) || new Set(value.map(item => item.id)).size !== value.length) {
    throw new Error('Wait requires distinct owned Calls')
  }
  return value as readonly WaitingCall[]
}

// Input wakes the waiting caller. A foreground child is superseded. Background children keep running.
export function checkInterruptible(wait: {interruptible?: unknown; io?: unknown}): void {
  if (wait.interruptible !== undefined && (wait.interruptible !== true || isObject(wait.io) && wait.io.input !== undefined))
    throw new Error('An interruptible wait cannot lend its input')
}

// A returned body proposes its next position and one operation together. This
// is an executor boundary, not authored loop/daemon configuration.
export type StartSpec = Readonly<{binding: string; input: Value; access?: ChildAccess}>
export type CallSuspension = Readonly<{continuation: Content; wait:
  Readonly<{operation: 'call'; binding: string; input: Value; access?: ChildAccess;
    // Endpoint connections are retained with admission. Input consumption and
    // output transfer still use the Session's single acceptance boundary.
    io?: Connection; interruptible?: true
    // An internal inference is recorded as work, including usage. It cannot
    // supply a user message or publish an assistant reply through History.
    internal?: string}>
  // Admission resumes with the accepted identity while the child progresses.
  // A later call.wait observes this same child, never a new invocation.
  | Readonly<{operation: 'call.start'; binding: string; input: Value; access?: ChildAccess; internal?: string}>}>
export type CallBatchWait = Readonly<{operation: 'call.batch'; calls: readonly StartSpec[]; wait?: 'all'; interruptible?: true}>
export type BatchWaitOptions = Pick<CallBatchWait, 'wait' | 'interruptible'>
// Readiness observes a port or child without consuming its value.
export type Readiness = Readonly<{operation: 'io.read'} | {operation: 'call.read' | 'call.wait'; id: string}>
export function readReadiness(value: unknown): readonly Readiness[] {
  if (!Array.isArray(value) || !value.length || value.some(item => !isObject(item) ||
    !(item.operation === 'io.read' && hasKeys(item, ['operation'])
    || (item.operation === 'call.read' || item.operation === 'call.wait') && hasKeys(item, ['operation','id']) && typeof item.id === 'string' && item.id)))
    throw new Error('Invalid wait for readiness')
  return value as readonly Readiness[]
}

export type Suspension = Readonly<{continuation: Continuation; wait:
  | CallSuspension['wait']
  | CallBatchWait
  | Readonly<{operation:'ready'; choices: readonly Readiness[]}>
  | Readonly<{operation: 'call.wait'; interruptible?: true; all?: true; calls: readonly WaitingCall[]}>
  | Readonly<{operation: 'io.write'; value: Value}>
  | Readonly<{operation: 'call.read'; id: string; remember?: true}>
  | Readonly<{operation: 'io.read'; remember?: true}>
  | Readonly<{operation: 'io.poll'; sealIfEmpty?: true}>
  | Readonly<{operation: 'timer.delay'; ms: number}>
}>

// Accepted child identity points to the Session's original Call and outcome.
// Consumed input lives here until the next accepted transition replaces it.
export type Suspended<Position = Continuation> = Readonly<{continuation: Position; wait:
  | Readonly<{operation:'ready'; choices: readonly Readiness[]; selected: number | null}>
  | Readonly<{operation: 'io.write'}>
  | Readonly<{operation: 'call.read'; id: string; message: Message}>
  | Readonly<{operation: 'io.read'; message: Message | null; remember?: true}>
  | Readonly<{operation: 'io.poll'; values: readonly Value[]}>
  | Readonly<{operation: 'timer.delay'; timer: TimerView}>
  | Readonly<{operation: 'call'; id: string; io?: Connection; interruptible?: true}>
  | Readonly<{operation: 'call.start'; id: string}>
  | Readonly<{operation: 'call.batch'; ids: readonly string[]; wait?: 'all'; interruptible?: true}>
  | Readonly<{operation: 'call.wait'; interruptible?: true; all?: true; calls: readonly WaitingCall[]; selected: string | null}>
}>

// An address and a timer belong to the execution. A message belongs to its
// author. Relocation never rewrites strings in a user value.
export function mapWait(wait: Suspended['wait'], call: (id: string) => string, shift: (time: number) => number): Suspended['wait'] {
  const child = <T extends {id: string}>(item: T) => ({...item, id: call(item.id)})
  switch (wait.operation) {
    case 'call':
    case 'call.start':
    case 'call.read': return child(wait)
    case 'call.batch': return {...wait, ids: wait.ids.map(call)}
    case 'call.wait': return {...wait, calls: readWaitingCalls(wait.calls.map(child)), selected: wait.selected && call(wait.selected)}
    case 'ready': return {...wait, choices: wait.choices.map(item => 'id' in item ? child(item) : item)}
    case 'timer.delay': return {...wait, timer: {...wait.timer, deadline: shift(wait.timer.deadline)}}
    case 'io.write':
    case 'io.read':
    case 'io.poll': return wait
  }
}

export type Resumption =
  | Readonly<{operation:'ready'; selected: number}>
  | Readonly<{operation: 'io.write'}>
  | Readonly<{operation: 'call.read'; id: string; message: Message}>
  | Readonly<{operation: 'io.read'; message: Message}>
  | Readonly<{operation: 'io.poll'; values: readonly Value[]}>
  | Readonly<{operation: 'timer.delay'}>
  | Readonly<{operation: 'call'; id: string; outcome: Outcome; forkable?: true}>
  | Readonly<{operation: 'call.start'; id: string}>
  | Readonly<{operation: 'call.batch'; ids: readonly string[]}>
  | Readonly<{operation: 'call.wait'; id: string; outcome: Outcome; forkable?: true}>

export function captureSuspension(input: unknown, byteLimit: number): Suspension {
  // The saved position and the next operation are separate values. Forwarding
  // a page must not charge it against the position that recorded its receipt.
  const envelope = '{"continuation":,"wait":}'.length
  const {value, bytes} = captureWithSize(input, Math.min(Number.MAX_SAFE_INTEGER, 2 * valueByteLimit(byteLimit) + envelope))
  if (!isObject(value) || !hasKeys(value, ['continuation', 'wait'])) throw new Error('Invalid suspension')
  if (bytes > byteLimit + envelope) {
    const saved = jsonBytes(value.continuation!)
    checkValueBytes(saved, byteLimit)
    checkValueBytes(bytes - saved - envelope, byteLimit)
  }
  const continuation = readContinuation(value.continuation!)
  const wait = value.wait
  if (!isObject(wait)) throw new Error('Invalid wait')
  const keys = Object.keys(wait)
  if (wait.operation === 'ready' && hasKeys(wait, ['operation', 'choices'])) return {continuation, wait:{operation:'ready', choices:readReadiness(wait.choices)}}
  if (wait.operation === 'io.write' && hasKeys(wait, ['operation', 'value'])) return {continuation, wait: {operation: 'io.write', value: wait.value!}}
  if (wait.operation === 'call.read' || wait.operation === 'io.read') {
    if (wait.remember !== undefined && wait.remember !== true) throw new Error('Invalid read retention')
    const retain = wait.remember ? {remember: true as const} : {}
    if (wait.operation === 'call.read' && hasKeys(wait, ['operation', 'id'], ['remember']) && typeof wait.id === 'string' && wait.id)
      return {continuation, wait: {operation: 'call.read', id: wait.id, ...retain}}
    if (wait.operation === 'io.read' && hasKeys(wait, ['operation'], ['remember'])) return {continuation, wait: {operation: 'io.read', ...retain}}
  }
  if (wait.operation === 'io.poll' && hasKeys(wait, ['operation'], ['sealIfEmpty']) && (wait.sealIfEmpty === undefined || wait.sealIfEmpty === true))
    return {continuation, wait: {operation: 'io.poll', ...(wait.sealIfEmpty && {sealIfEmpty: true})}}
  if (wait.operation === 'timer.delay' && keys.length === 2 && typeof wait.ms === 'number') return {continuation, wait: {operation: 'timer.delay', ms: wait.ms}}
  if (wait.operation === 'call.wait' && hasKeys(wait, ['operation', 'calls'], ['interruptible', 'all'])) {
    checkInterruptible(wait)
    if (wait.all !== undefined && wait.all !== true) throw new Error('Invalid wait')
    return {continuation, wait: {operation: 'call.wait', calls: readWaitingCalls(wait.calls),
      ...(wait.interruptible && {interruptible: true}), ...(wait.all && {all: true})}}
  }
  if (wait.operation === 'call.batch' && hasKeys(wait, ['operation', 'calls'], ['wait', 'interruptible']) && Array.isArray(wait.calls) && wait.calls.length > 0) {
    if (wait.wait !== undefined && wait.wait !== 'all') throw new Error('Invalid wait')
    if (wait.interruptible !== undefined && wait.wait !== 'all') throw new Error('Invalid wait')
    checkInterruptible(wait)
    for (const item of wait.calls) {
      if (!isObject(item) || typeof item.binding !== 'string' || !item.binding || !hasKeys(item, ['binding', 'input'], ['access']))
        throw new Error('Invalid wait')
      if (item.access !== undefined) readChildAccess(item.access as Value)
    }
    return {continuation, wait: wait as CallBatchWait}
  }
  if ((wait.operation === 'call' || wait.operation === 'call.start') && typeof wait.binding === 'string' && wait.binding && 'input' in wait
    && keys.every(key => ['operation', 'binding', 'input', 'access', 'internal'].includes(key) || (key === 'io' || key === 'interruptible') && wait.operation === 'call')) {
    // Access validation and narrowing remain at Session admission. Shape checks
    // prevent malformed values from becoming omitted/default authority.
    if (wait.access !== undefined) readChildAccess(wait.access)
    if (wait.io !== undefined) readConnection(wait.io)
    checkInterruptible(wait)
    if (wait.internal !== undefined) name(wait.internal)
    return {continuation, wait: wait as CallSuspension['wait']}
  }
  throw new Error('Invalid wait')
}
