import type {Api} from './api.ts'
import {destination, type Destination} from '../../machine/ports/destination.ts'

/** Links may observe or use the machine's idempotent default-open operation.
 * Resolves the thread, or the technical execution, that the destination shows:
 * a message shows in its thread; a workspace file opens in a workspace view. */
export async function openDestination(api: Api, value: Destination, signal: AbortSignal): Promise<string> {
  const target = destination(value)
  signal.throwIfAborted()
  const info = await api.info(signal)
  signal.throwIfAborted()
  if (info.machineId !== target.machineId || info.generation !== target.generation) throw new Error('Destination belongs to another machine or generation')
  if (target.kind === 'execution') return (await api.status(target.id, signal)).id
  if (target.kind === 'thread') return (await api.thread(target.id, signal)).id
  if (target.kind === 'message') return (await api.thread(target.thread, signal)).id
  if (target.kind === 'file') throw new Error('A workspace file opens in the workspace view of its thread')
  const agent = info.agents.find(item => item.id === target.id)
  if (!agent || !agent.available) throw new Error(agent?.reason ?? 'Agent is unavailable')
  return (await api.openAgent(agent.id, signal)).sessionId
}
