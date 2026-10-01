import type { Json } from '../../machine/memory/value.ts'
import type { Api } from './api.ts'
import { validateDestination, type Destination } from './destination.ts'

export type OpenedDestination = Readonly<{
  destination: Destination
  target: 'instance' | 'execution'
  id: string
  created: boolean
}>

export type MachineIdentity = Readonly<{ machineId: string; generation?: number }>

export async function openDestination(api: Api, value: Destination, signal: AbortSignal, requestId: string, input?: Json,
  expected?: MachineIdentity): Promise<OpenedDestination> {
  const destination = validateDestination(value)
  const info = await api.info(signal)
  if (info.machineId !== destination.machineId) throw new Error('Destination belongs to another machine')
  if (destination.generation !== undefined && info.generation !== destination.generation) throw new Error('Destination belongs to another machine generation')
  if (expected !== undefined && (info.machineId !== expected.machineId
    || expected.generation !== undefined && info.generation !== expected.generation)) {
    throw new Error('Connected machine changed while opening destination')
  }
  if (destination.kind === 'instance') {
    const instances = await api.instances(signal)
    const instance = instances.find(item => item.id === destination.instanceId)
    if (!instance) throw new Error('Agent instance was not found')
    if (!instance.available) throw new Error(instance.reason ?? 'Agent instance is unavailable')
    return { destination, target: 'instance', id: instance.id, created: false }
  }
  if (destination.kind === 'agent') {
    if (destination.action === 'open') {
      const executionId = await api.openAgent(destination.selectionId, signal)
      const instance = (await api.instances(signal)).find(item => item.executionId === executionId)
      if (!instance) throw new Error('Opened agent instance was not found')
      return { destination, target: 'instance', id: instance.id, created: false }
    }
    return { destination, target: 'instance', id: await api.startAgent(destination.selectionId, requestId, signal, input), created: true }
  }
  return { destination, target: 'execution', id: await api.invoke(destination.root, destination.entry, requestId, signal, input), created: true }
}
