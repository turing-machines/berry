import { address, type Json } from '../history/value.ts'
import type { Call, Outcome, Target } from './call.ts'
import type { Limits } from './limits.ts'
import type { PortRecord } from '../ports/port.ts'

export type Event = Readonly<{ executionId: string; at: number }> & (
  | Readonly<{ type: 'execution.started'; target: Target; input: string | null; parentCallId: string | null;
      rootId: string; permissions: readonly string[]; limits: Limits; requestId?: string; previousExecutionId?: string }>
  | Readonly<{ type: 'execution.stepped'; state: string; consume: readonly string[]; calls: readonly Call[];
      consumeMessages?: readonly string[]; wait?: boolean }>
  | Readonly<{ type: 'port.message'; portId: string; message: PortRecord }>
  | Readonly<{ type: 'port.consumed'; portId: string; messages: readonly string[] }>
  | Readonly<{ type: 'call.dispatched'; callId: string }>
  | Readonly<{ type: 'call.completed'; callId: string; outcome: Outcome; observed: boolean }>
  | Readonly<{ type: 'call.observed'; callId: string; outcome: Outcome }>
  | Readonly<{ type: 'execution.completed'; outcome: Outcome }>
)

export function eventJson(event: Event): Json {
  return ('outcome' in event ? { ...event, outcome: address(event.outcome) } : event) as unknown as Json
}

export function readEvent(value: Json, read: (ref: string) => Json): Event {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid execution event')
  const event = value as unknown as Event
  if (typeof event.executionId !== 'string' || !Number.isSafeInteger(event.at)
    || !['execution.started', 'execution.stepped', 'call.dispatched', 'call.completed', 'call.observed', 'execution.completed', 'port.message', 'port.consumed'].includes(event.type)) {
    throw new Error('Invalid execution event envelope')
  }
  const fields: Record<Event['type'], readonly string[]> = {
    'execution.started': ['target', 'input', 'parentCallId', 'rootId', 'permissions', 'limits', ...('requestId' in event ? ['requestId'] : []), ...('previousExecutionId' in event ? ['previousExecutionId'] : [])],
    'execution.stepped': ['state', 'consume', 'calls', ...('consumeMessages' in event ? ['consumeMessages'] : []), ...('wait' in event ? ['wait'] : [])],
    'port.message': ['portId', 'message'],
    'port.consumed': ['portId', 'messages'],
    'execution.completed': ['outcome'],
    'call.dispatched': ['callId'],
    'call.completed': ['callId', 'outcome', 'observed'],
    'call.observed': ['callId', 'outcome'],
  }
  if (Object.keys(value).sort().join() !== ['type', 'executionId', 'at', ...fields[event.type]].sort().join()) {
    throw new Error('Invalid execution event fields')
  }
  if ('outcome' in event) {
    const ref = (value as Record<string, Json>)['outcome']
    if (typeof ref !== 'string') throw new Error('Invalid outcome reference')
    return { ...event, outcome: read(ref) as Outcome }
  }
  return event
}
