import type {Machine} from '../../machine/machine.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {ToolResult} from '../../machine/control/tool.ts'

// Effectful Tool fixtures use actual dispatch provenance, including their exact
// delegation metadata. Direct execute calls cannot invent an admitted caller.
export async function callTool(machine: Machine, binding: Binding, args: Json): Promise<ToolResult> {
  machine.supply([binding, {id: 'fixture_tool_caller', version: '1',
    definition: {name: 'fixture_tool_caller', description: 'Dispatch one controlled Tool call'},
    step: ({input, state, results}) => state === null
      ? {state: true, consume: [], calls: [{target: (input as {target: string}).target, args: (input as {args: Json}).args}]}
      : {state, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}}])
  const id = await machine.start('fixture_tool_caller', {target: binding.id, args}, [binding.id],
    {calls: 1, steps: 4, concurrency: 1, deadline: Date.now() + 60000})
  const outcome = await machine.run(id)
  return {isError: outcome.status !== 'completed', content: outcome.content}
}
