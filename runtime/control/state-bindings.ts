import {stateOperations} from '../history/state-operations.ts'
import type {StateOperation} from '../history/state.ts'
import type {BindingDefinition} from '../linking/binding.ts'
import type {Value} from '../memory/value.ts'

// The Call commits each proposed transition under the session's writer generation
// and the calling routine's monotonically narrowed State capability.
export const stateBindings: readonly BindingDefinition[] = stateOperations.map(({requirement, ...operation}) => {
  if (operation.id === 'state_cas') {
    return {
      ...operation, body: requirement.value,
      executor: {proposalsOnly: true, async execute(ctx) {
        const {key, expectedVersion, value} = ctx.input as {key: string; expectedVersion: number; value: Value}
        return {state: {cas: true, key, expectedVersion, value} as StateOperation}
      }},
    }
  }
  return {
    ...operation, body: requirement.value,
    executor: {proposalsOnly: true, async execute(ctx) {return {state: ctx.input as StateOperation}}},
  }
})
