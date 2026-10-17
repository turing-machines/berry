import { hasKeys, isObject } from '../../utils/object.ts'
import { address, type Json } from '../memory/value.ts'
import type { Call, Outcome, Target } from './call.ts'
import type { Limits } from './limits.ts'
import type { PortRecord } from '../ports/port.ts'

export type Event = Readonly<{ executionId: string; at: number }> & (
  | Readonly<{ type: 'execution.started'; target: Target; input: string | null; parentCallId: string | null;
      rootId: string; permissions: readonly string[]; limits: Limits; allowance?: string; requestId?: string; previousExecutionId?: string; resetState?: true; origin?: Json;
      // A thread spawned inside a session names the thread that spawned it.
      parentThreadId?: string }>
  | Readonly<{ type: 'execution.stepped'; state: string; consume: readonly string[]; calls: readonly Call[];
      consumeMessages?: readonly string[]; wait?: boolean; again?: boolean }>
  | Readonly<{ type: 'port.message'; portId: string; message: PortRecord }>
  | Readonly<{ type: 'port.consumed'; portId: string; messages: readonly string[] }>
  | Readonly<{ type: 'call.dispatched'; callId: string }>
  | Readonly<{ type: 'call.recovering'; callId: string }>
  | Readonly<{ type: 'call.retrying'; callId: string; outcome: Outcome; delay_ms: number; mode?: 'recover' }>
  | Readonly<{ type: 'call.completed'; callId: string; outcome: Outcome; observed: boolean }>
  | Readonly<{ type: 'call.observed'; callId: string; outcome: Outcome }>
  | Readonly<{ type: 'call.reconciled'; callId: string; reason: string }>
  | Readonly<{ type: 'execution.completed'; outcome: Outcome }>
  | Readonly<{ type: 'execution.advanced'; target: Target; input: string | null; permissions: readonly string[]; offset: number; outcome: Outcome }>
  // Recorded on a thread's latest execution: the thread takes no further input.
  | Readonly<{ type: 'thread.closed' }>
)

export function eventJson(event: Event): Json {
  return ('outcome' in event ? { ...event, outcome: address(event.outcome) } : event) as unknown as Json
}

export async function readEvent(value: Json, read: (ref: string) => Promise<Json>): Promise<Event> {
  if (!isObject(value)) throw new Error('Invalid execution event')
  const event = value as unknown as Event
  if (typeof event.executionId !== 'string' || !Number.isSafeInteger(event.at)
    || !['execution.started', 'execution.stepped', 'execution.advanced', 'call.dispatched', 'call.recovering', 'call.retrying', 'call.completed', 'call.observed', 'call.reconciled', 'execution.completed', 'port.message', 'port.consumed', 'thread.closed'].includes(event.type)) {
    throw new Error('Invalid execution event envelope')
  }
  const fields: Record<Event['type'], readonly string[]> = {
    'execution.started': ['target', 'input', 'parentCallId', 'rootId', 'permissions', 'limits', ...('allowance' in event ? ['allowance'] : []), ...('requestId' in event ? ['requestId'] : []), ...('previousExecutionId' in event ? ['previousExecutionId'] : []), ...('resetState' in event ? ['resetState'] : []), ...('origin' in event ? ['origin'] : []), ...('parentThreadId' in event ? ['parentThreadId'] : [])],
    'execution.stepped': ['state', 'consume', 'calls', ...('consumeMessages' in event ? ['consumeMessages'] : []), ...('wait' in event ? ['wait'] : []), ...('again' in event ? ['again'] : [])],
    'port.message': ['portId', 'message'],
    'port.consumed': ['portId', 'messages'],
    'execution.completed': ['outcome'],
    'execution.advanced': ['target', 'input', 'permissions', 'offset', 'outcome'],
    'call.dispatched': ['callId'],
    'call.recovering': ['callId'],
    'call.retrying': ['callId', 'outcome', 'delay_ms', ...('mode' in event ? ['mode'] : [])],
    'call.completed': ['callId', 'outcome', 'observed'],
    'call.observed': ['callId', 'outcome'],
    'call.reconciled': ['callId', 'reason'],
    'thread.closed': [],
  }
  if (!hasKeys(value, ['type', 'executionId', 'at', ...fields[event.type]])) {
    throw new Error('Invalid execution event fields')
  }
  if (event.type === 'call.reconciled') validateReconciliation(event.reason)
  if ('outcome' in event) {
    const ref = (value as Record<string, Json>)['outcome']
    if (typeof ref !== 'string') throw new Error('Invalid outcome reference')
    return { ...event, outcome: await read(ref) as Outcome }
  }
  return event
}

export function validateReconciliation(reason: string): void {
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 4096) throw new Error('Reconciliation requires a reason of 1–4096 characters')
}
