import type {Usage} from '../machine/usage.ts'
import type {HostChannel} from '../server/channel.ts'

export function usageResource(usage: Usage): HostChannel {
  const read = async (signal: AbortSignal) => { signal.throwIfAborted(); return usage.read() }
  return {name: 'usage', read,
    send: async () => { throw new Error('Usage is read-only. Configure BERRY_BUDGET_USD on the host to set an estimated spending threshold.') },
    subscribe: async function* (signal) { yield await read(signal) }}
}
