import type {Machine} from '../machine/machine.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ExecutionView} from '../machine/control/execution.ts'
import {validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {stateTools} from '../machine/state.ts'
import {retainedExports} from '../machine/installations.ts'
import {instanceOpening} from '../machine/agents.ts'

// A trusted adapter may bind an accepted action to another explicit instance.
// Its version pins that authority policy; Tool arguments never select a scope.
export type InstanceScope = Readonly<{
  version: string
  resolve: (root: ExecutionView, access: 'context' | 'state') => Promise<
    Readonly<{instanceId: string; source?: Json}> | Readonly<{error: string}> | undefined>
}>

const context: ToolDefinition = {name: "machine.instance.read", description: 'Read the stable root instance identity of this accepted call, how it was opened (startup, conversation, message for work another conversation started, instance or schedule) and, when the instance runs an installed export, the prepared root of that installation as preparation. For attached UI actions, returns their explicitly bound instance and source. This is naming/provenance, not a grant to another conversation, files or state. Standalone UI actions have no attached instance.',
  input: {type: 'object', properties: {}, additionalProperties: false}, output: {type: 'object'}}

export async function resolveInstance(machine: Machine, callId: string, target: string, access: 'context' | 'state', scope?: InstanceScope) {
  const accepted = await machine.queries.atCall(callId), caller = machine.inspect(accepted.id)
  const receipt = caller.calls.find(item => item.id === callId)
  if (!receipt?.dispatched || receipt.outcome || caller.outcome || receipt.target?.id !== target)
    return {error: 'Instance access requires an active admitted call'} as const
  const root = machine.inspect(machine.queries.first(caller.rootId))
  const resolved = await scope?.resolve(root, access) ?? {instanceId: root.id}
  if (access !== 'context' || 'error' in resolved) return resolved
  // How the instance was opened: by the host's startup, the person's client,
  // another conversation's work (a thread), an instance message or a schedule.
  const opened = machine.inspect(resolved.instanceId), opening = instanceOpening(opened.requestId)
  // Provenance includes the prepared root whose export this instance runs, so a
  // routine can name its own composition to a schedule or another start; naming
  // a root grants nothing.
  const execution = resolved.instanceId === root.id ? machine.inspect(caller.rootId) : machine.inspect(machine.queries.latest(resolved.instanceId))
  const origin = machine.executionOrigin(execution.id)
  const preparations = new Set(retainedExports(machine.installations, {...execution, ...(origin === undefined ? {} : {origin})}).map(item => item.prepared.root))
  const preparation = preparations.size === 1 ? [...preparations][0] : undefined
  return preparation === undefined ? {...resolved, opening} : {...resolved, opening, preparation}
}

export function instanceTools(machine: Machine, scope?: InstanceScope): readonly Binding[] {
  const state = machine.state
  if (!state) throw new Error('Instance access requires persistent state')
  if (scope && !scope.version.trim()) throw new Error('Instance scope requires an authority policy version')
  const definitions = stateTools(state, 'instance').map(binding => {
    if (!('tool' in binding)) throw new Error('State binding must be a Tool')
    const definition = binding.tool.definition
    return {...definition, name: definition.name.replace('machine.state.', 'machine.instance.state.'),
      description: definition.description.replace('shared persistent state', 'persistent state isolated to this call’s stable instance') + ' No namespace or instance ID is accepted from input. An attached UI action requires explicit access.state: instance.'}
  })
  return [context, ...definitions].map(definition => {
    const tool: Extract<Binding, {tool: unknown}>['tool'] = {definition, async execute(input, call) {
      validateInput(definition, input)
      call.signal.throwIfAborted()
      const resolved = await resolveInstance(machine, call.id, definition.name, definition.name === context.name ? 'context' : 'state', scope)
      call.signal.throwIfAborted()
      if ('error' in resolved) return {isError: true, content: {error: resolved.error}}
      if (definition.name === context.name) return {isError: false, content: resolved}
      const binding = stateTools(state, `instance:${address(resolved.instanceId).slice(7)}`)
        .find(item => item.id === definition.name.replace('machine.instance.state.', 'machine.state.'))!
      if (!('tool' in binding)) throw new Error('State binding must be a Tool')
      return binding.tool.execute(input, call)
    }}
    return {id: definition.name, version: address({implementation: scope?.version ?? 'instance-v1', definition}),
      tool: {...tool, ...(definition.name === "machine.instance.state.write" ? {} : {recover: tool.execute})}}
  })
}
