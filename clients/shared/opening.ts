import type {Api} from './api.ts'
import {destination, type Destination} from './destination.ts'

/** Links may observe or use the machine's idempotent default-open operation. */
export async function openDestination(api: Api, value: Destination, signal: AbortSignal): Promise<string> {
  const target = destination(value)
  signal.throwIfAborted()
  const info = await api.info(signal)
  signal.throwIfAborted()
  if (info.machineId !== target.machineId || info.generation !== target.generation) throw new Error('Destination belongs to another machine or generation')
  if(target.kind==='execution')return (await api.workspace(target.id,signal)).id
  let instances = await api.instances(signal)
  signal.throwIfAborted()
  if (target.kind === 'instance') {
    if (!instances.some(item => item.id === target.id)) throw new Error('Agent instance was not found')
    return target.id
  }
  const agent = info.agents.find(item => item.id === target.id)
  if (!agent || !agent.available) throw new Error(agent?.reason ?? 'Agent is unavailable')
  const executionId = await api.openAgent(agent.id, signal)
  instances = await api.instances(signal)
  signal.throwIfAborted()
  const instance = instances.find(item => item.executionId === executionId || item.id === agent.instanceId)
  if (!instance) throw new Error('Opened agent instance was not found')
  return instance.id
}
