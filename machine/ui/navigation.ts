import {hasKeys, isObject} from '../../utils/object.ts'

export type Navigation = Readonly<{type: 'ui.navigation'; call: string; execution: string; title: string;
  trigger: Readonly<{instance: string; message: string}>;
  destination: Readonly<{machineId: string; generation: number; kind: 'instance'; id: string}>}>
export function readNavigation(value: unknown): Navigation | undefined {
  if (!isObject(value) || value.type !== 'ui.navigation') return undefined
  const text = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 512
  const target = value.destination, trigger = value.trigger
  if (!hasKeys(value, ['type', 'call', 'execution', 'title', 'trigger', 'destination']) || !text(value.call) || !text(value.execution) || !text(value.title)
    || !isObject(trigger) || !hasKeys(trigger, ['instance', 'message']) || !text(trigger.instance) || !text(trigger.message)
    || !isObject(target) || !hasKeys(target, ['machineId', 'generation', 'kind', 'id']) || target.kind !== 'instance'
    || !text(target.machineId) || !text(target.id) || !Number.isSafeInteger(target.generation) || Number(target.generation) < 0) return undefined
  return value as Navigation
}
