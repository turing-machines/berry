import {encode} from '../../machine/memory/value.ts'
import type {StepInput} from '../../machine/control/step.ts'

export type ReplayInput = Pick<StepInput, 'state' | 'input' | 'calls' | 'messages' | 'notifications'> & Readonly<{
  results: readonly Readonly<{id: string}>[]
  inherited: boolean
  pending: boolean
}>

// History owns the full invocation. A code position replays only its own calls;
// earlier outcomes arrive through explicit notifications, not another copy of
// every completed predecessor. Current results already live in calls.
export function encodeInput(input: StepInput): string {
  return encode({state: input.state, ...(input.input === undefined ? {} : {input: input.input}),
    calls: input.calls, results: input.results.map(({id}) => ({id})), messages: input.messages,
    ...(input.notifications ? {notifications: input.notifications} : {}),
    inherited: !!input.background?.length, pending: !!input.background?.some(call => !call.outcome)})
}
