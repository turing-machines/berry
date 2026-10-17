import {hasKeys, isObject} from '../../utils/object.ts'

export type Navigation = Readonly<{type: 'ui.navigation'; call: string; execution: string; title: string;
  trigger: Readonly<{thread: string; message: string}>;
  destination: Readonly<{machineId: string; generation: number; kind: 'thread'; id: string}>}>
export function readNavigation(value: unknown): Navigation | undefined {
  if (!isObject(value) || value.type !== 'ui.navigation') return undefined
  const text = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 512
  const target = value.destination, trigger = value.trigger
  if (!hasKeys(value, ['type', 'call', 'execution', 'title', 'trigger', 'destination']) || !text(value.call) || !text(value.execution) || !text(value.title)
    || !isObject(trigger) || !hasKeys(trigger, ['thread', 'message']) || !text(trigger.thread) || !text(trigger.message)
    || !isObject(target) || !hasKeys(target, ['machineId', 'generation', 'kind', 'id']) || target.kind !== 'thread'
    || !text(target.machineId) || !text(target.id) || !Number.isSafeInteger(target.generation) || Number(target.generation) < 0) return undefined
  return value as Navigation
}
