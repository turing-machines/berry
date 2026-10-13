import {readOutcome} from './call.ts'
import type {CallRequest, Step, StepInput} from './step.ts'

// A single call lowered to the existing Step contract. Its accepted outcome is
// returned unchanged; inherited asynchronous work still belongs to this owner.
// The caller supplies the request; Control owns admission, effects and recovery.
export async function invoke({memory, state, calls, results, background = [], notifications = []}: StepInput, request: CallRequest): Promise<Step> {
  const consume = [...results, ...notifications].map(result => result.id)
  if (state === null) return {state: true, consume, calls: [request]}
  const outcome = calls[0]?.outcome
  return {state, consume, calls: [],
    ...(outcome && (outcome.status !== 'completed' || !background.some(call => !call.outcome)) ? {result: await readOutcome(outcome, ref => memory!.get(ref))} : {})}
}
