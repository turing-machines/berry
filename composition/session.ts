import type {Machine} from '../machine/machine.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ExecutionView} from '../machine/control/execution.ts'
import {validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {address, immutable, type Json} from '../machine/memory/value.ts'
import {stateTools} from '../machine/state.ts'
import {retainedExports} from '../machine/installations.ts'
import {sessionOpening, threadStatus} from '../machine/agents.ts'

// A trusted adapter may bind an accepted action to another explicit session.
// Its version pins that authority policy; Tool arguments never select a scope.
export type SessionScope = Readonly<{
  version: string
  resolve: (root: ExecutionView, access: 'context' | 'state') => Promise<
    Readonly<{sessionId: string; source?: Json}> | Readonly<{error: string}> | undefined>
}>

const read: ToolDefinition = immutable({name: 'machine.session.read', description: 'Read this call\'s own session: its ID, the thread this call runs in and the thread that spawned it, how the session was opened (startup, conversation, session, delegation from another session\'s work, or schedule), the prepared root of the installation it runs as preparation, and each of its threads with its status. For attached UI actions, returns their explicitly bound session and source. This is naming and state, not a grant to another session, files or state. Standalone UI actions have no attached session.',
  input: {type: 'object', properties: {}, additionalProperties: false}, output: {type: 'object'}})

export async function resolveSession(machine: Machine, callId: string, target: string, access: 'context' | 'state', scope?: SessionScope) {
  const accepted = await machine.queries.atCall(callId), caller = machine.inspect(accepted.id)
  const receipt = caller.calls.find(item => item.id === callId)
  if (!receipt?.dispatched || receipt.outcome || caller.outcome || receipt.target?.id !== target)
    return {error: 'Session access requires an active admitted call'} as const
  const session = machine.inspect(machine.queries.session(caller.id))
  const resolved = await scope?.resolve(session, access) ?? {sessionId: session.id}
  if ('error' in resolved) return resolved
  if (access !== 'context') return {session: resolved.sessionId, ...(resolved.source === undefined ? {} : {source: resolved.source})}
  const thread = machine.queries.thread(caller.id), own = resolved.sessionId === session.id
  const opened = machine.inspect(resolved.sessionId), opening = sessionOpening(opened.requestId)
  // Provenance includes the prepared root whose export this session runs, so a
  // routine can name its own composition to a schedule or another start; naming
  // a root grants nothing.
  const execution = machine.inspect(machine.queries.latest(resolved.sessionId))
  const origin = machine.executionOrigin(execution.id)
  const preparations = new Set(retainedExports(machine.installations, {...execution, ...(origin === undefined ? {} : {origin})}).map(item => item.prepared.root))
  const preparation = preparations.size === 1 ? [...preparations][0] : undefined
  const threads = machine.queries.threads(resolved.sessionId).map(id => {
    const latest = machine.inspect(machine.queries.latest(id)), available = machine.hasTarget(latest.target)
    return {thread: id, ...(machine.inspect(id).parentThreadId === undefined ? {} : {parentThreadId: machine.inspect(id).parentThreadId}),
      status: threadStatus(latest, available, available && machine.canResume(latest.id)), ...(latest.closed ? {closed: true} : {})}
  })
  const {sessionId, ...attached} = resolved
  return {session: sessionId, ...attached, ...(own ? {thread, ...(thread === session.id ? {} : {parentThreadId: machine.inspect(thread).parentThreadId})} : {}),
    ...(opening === undefined ? {} : {opening}), ...(preparation === undefined ? {} : {preparation}), threads}
}

export function sessionTools(machine: Machine, scope?: SessionScope): readonly Binding[] {
  const state = machine.state
  if (!state) throw new Error('Session access requires persistent state')
  if (scope && !scope.version.trim()) throw new Error('Session scope requires an authority policy version')
  const definitions = stateTools(state, 'session').map(binding => {
    if (!('tool' in binding)) throw new Error('State binding must be a Tool')
    const definition = binding.tool.definition
    return {...definition, name: definition.name.replace('machine.state.', 'machine.session.state.'),
      description: definition.description.replace('shared persistent state', 'persistent state isolated to this call’s session') + ' No namespace or session ID is accepted from input. An attached UI action requires explicit access.state: session.'}
  })
  return [read, ...definitions].map(definition => {
    const tool: Extract<Binding, {tool: unknown}>['tool'] = {definition, async execute(input, call) {
      validateInput(definition, input)
      call.signal.throwIfAborted()
      const resolved = await resolveSession(machine, call.id, definition.name, definition.name === read.name ? 'context' : 'state', scope)
      call.signal.throwIfAborted()
      if ('error' in resolved) return {isError: true, content: {error: resolved.error}}
      if (definition.name === read.name) return {isError: false, content: resolved as Json}
      const binding = stateTools(state, `session:${address(resolved.session).slice(7)}`)
        .find(item => item.id === definition.name.replace('machine.session.state.', 'machine.state.'))!
      if (!('tool' in binding)) throw new Error('State binding must be a Tool')
      return binding.tool.execute(input, call)
    }}
    return {id: definition.name, version: address({implementation: scope?.version ?? 'session-v1', definition}),
      tool: {...tool, ...(definition.name === 'machine.session.state.write' ? {} : {recover: tool.execute})}}
  })
}
