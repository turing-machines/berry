import {readCall, type CallDetails} from '../../machine/control/call.ts'
import {limits} from './limits.ts'
import {encode} from '../../machine/memory/value.ts'
import type {StepInput} from '../../machine/control/step.ts'

export type ReplayInput = Pick<StepInput, 'state' | 'input' | 'messages' | 'notifications'> & Readonly<{
  calls: readonly CallDetails[]
  results: readonly Readonly<{id: string}>[]
  inherited: boolean
  pending: boolean
}>

// History owns the full invocation. A code position replays only its own calls;
// earlier outcomes arrive through explicit notifications, not another copy of
// every completed predecessor. Current results already live in calls.
export async function encodeInput(input: StepInput): Promise<string> {
  const calls: CallDetails[] = []
  let bytes = 0
  const read = async (ref: string) => {
    if (!input.memory) throw new Error('Code replay requires its retained outcomes')
    const value = await input.memory.get(ref)
    bytes += Buffer.byteLength(encode(value))
    if (bytes > limits.bytes) throw new Error('JavaScript input limit exceeded')
    return value
  }
  for (const call of input.calls) calls.push(await readCall(call, read))
  return encode({state: input.state, ...(input.input === undefined ? {} : {input: input.input}),
    calls, results: input.results.map(({id}) => ({id})), messages: input.messages,
    ...(input.notifications ? {notifications: input.notifications} : {}),
    inherited: !!input.background?.length, pending: !!input.background?.some(call => !call.outcome)})
}
