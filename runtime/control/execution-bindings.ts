import {sessionModelUpdate, admissionRecord, configureSession, deleteSession, renameSession, sendSession, startSession, stopSession, waitSession} from './access.ts'
import {sessionTitle} from './session/summary.ts'
import type {AccessPolicy} from './access-bindings.ts'
import {SessionAuthority} from './session/authority.ts'
import {InvalidCallInput} from '../linking/invalid-call-input.ts'
import {CommitRefused} from '../history/store.ts'
import {Request} from '../history/request.ts'
import {Content} from '../memory/content.ts'
import type {Value} from '../memory/value.ts'
import type {BindingDefinition} from '../linking/binding.ts'
import type {Control} from './control.ts'
import {intrinsicWait, type Executor, type InvocationContext} from './executor.ts'
import {executionOperations, readInput, writeOutput, type ExecutionOperation, type ReadMode} from './execution-operations.ts'
import {failure, refusalValue} from './outcome.ts'
import {Thread} from './thread.ts'
import type {ThreadExposure} from './thread.ts'

type Result = Awaited<ReturnType<Executor['execute']>>

// Only the kernel resolves the invocation identity. An authored argument can
// select a child of its caller, or a scoped sibling when the host granted
// session management authority to the calling session.
export function executionBindings(control: Control, policy?: AccessPolicy): readonly BindingDefinition[] {
  async function execute(id: ExecutionOperation, ctx: InvocationContext): Promise<Result> {
    const {sessionId, input, resumption, signal} = ctx
    const session = control.resident(sessionId), tool = session.call(ctx.id), caller = tool.caller
    const args = input as Record<string, Value>
    const checkSession = async (target: string) => {
      const scope = SessionAuthority.scope(session.access.scope)
      const access = await control.catalog.check(scope, target, signal)
      if ((id === 'thread_send' || id === sendSession.tool) && session.maySendTo(target)) return scope
      if (access.creator === caller.id) return scope
      if (session.access.manageSessions && (id === configureSession.tool || id === stopSession.tool || id === deleteSession.tool || id === sendSession.tool || id === renameSession.tool)) {
        if (policy) {
          const granted = typeof policy === 'function' ? policy : await policy.forEntry(session.primaryCall.binding, signal)
          signal.throwIfAborted()
          if (!granted(id)) throw new Error('Session management grant has been withdrawn')
        }
        return scope
      }
      throw new Error('Session is outside the calling routine’s children')
    }
    let value: Value = null
    switch (id) {
      case 'thread_spawn':
        value = await session.spawn(tool)
        break
      case 'thread_publish':
        await session.publishThread(caller, args.thread as string, args.expose as ThreadExposure)
        break
      case 'thread_read':
      case 'thread_send':
      case 'thread_interrupt':
      case 'thread_close': {
        const address = args.thread as string
        const primary = Thread.primarySession(address)
        if (primary && primary !== sessionId) {
          if (id === 'thread_close') throw new Error('Use session_stop to stop a session’s primary thread')
          await checkSession(primary)
          if (id === 'thread_read') value = await control.inspectPrimary(primary, (args.mode ?? 'status') as ReadMode, signal)
          if (id === 'thread_send') value = await control.send(primary, args.value!, Request.keyForCall(tool.id))
          if (id === 'thread_interrupt') await control.interrupt(primary, args.call as string)
          break
        }
        const root = session.ownedThread(caller, address).root
        if (id === 'thread_read') value = await root.inspect((args.mode ?? 'status') as ReadMode, signal)
        if (id === 'thread_send') value = await root.send(args.value!, Request.keyForCall(tool.id))
        if (id === 'thread_interrupt') await root.interrupt(args.call as string)
        if (id === 'thread_close') await root.cancel()
        break
      }
      case 'call_read':
      case 'call_send':
      case 'call_cancel': {
        const child = caller.ownedCall(args.call as string)
        if (child === tool) throw new Error('A control operation cannot target itself')
        if (id === 'call_read') value = await child.inspect((args.mode ?? 'status') as ReadMode, signal)
        if (id === 'call_send') value = await child.send(args.value!, Request.keyForCall(tool.id))
        if (id === 'call_cancel') await child.cancel()
        break
      }
      case startSession.tool: {
        const target = caller.target(args.binding as string | undefined, tool.permissions)
        const argument = target.contract.readInput(args.input!)
        const linkage = session.select(target)
        const scope = SessionAuthority.scope(session.access.scope)
        const permissions = (args.permissions as string[] | undefined)?.map(name => caller.target(name, tool.permissions).id) ?? tool.permissions.bindings
        if (!permissions.includes(target.id)) throw new Error('Session entry is outside the delegated permissions')
        const persist = (args.persist ?? session.persist) as boolean
        // This journal namespace is part of the durable acceptance identity.
        // A tool rename must replay the original admission.
        const request = new Content(['session.open', tool.id], 2048).ref
        const reservation = await tool.reserve(args.calls as number)
        // The independent session keeps its allowance after the creating Call
        // finishes. Its request identity is stable across an admission replay.
        try {
          const accepted = await control.start(linkage, argument, {id: request, scope, creator: caller.id, permissions, calls: reservation.calls, deadline: tool.deadline, persist,
            ...(typeof args.title === 'string' && {title: args.title})})
          value = {...admissionRecord(accepted), thread: Thread.primaryId(accepted.sessionId)}
        } catch (error) {
          if (!(error instanceof CommitRefused || error instanceof InvalidCallInput)) return {status: 'unknown', value: failure(error)}
          await reservation.settle(0)
          throw error
        }
        break
      }
      case configureSession.tool: {
        const {sessionId: target, ...update} = args
        await checkSession(target as string)
        value = await control.configureSession(target as string, sessionModelUpdate(update), signal)
        break
      }
      case stopSession.tool: {
        const target = args.sessionId as string
        if (target !== sessionId) await checkSession(target)
        await control.stopSession(target)
        break
      }
      case deleteSession.tool: {
        const target = args.sessionId as string
        if (target === sessionId) throw new Error('A session cannot delete itself')
        const scope = await checkSession(target)
        await control.release(target, scope, signal)
        break
      }
      case renameSession.tool: {
        const target = args.sessionId as string
        const scope = target === sessionId ? SessionAuthority.scope(session.access.scope) : await checkSession(target)
        const title = sessionTitle(args.title, true)
        const expected = typeof args.expected === 'string' ? sessionTitle(args.expected) ?? null : args.expected as null | undefined
        await control.renameSession(target, scope, title, signal, expected)
        value = {title}
        break
      }
      case sendSession.tool: {
        const target = args.sessionId as string
        await checkSession(target)
        value = await control.send(target, args.value!, Request.keyForCall(tool.id), undefined, signal)
        break
      }
      case waitSession.tool: {
        const target = args.sessionId as string
        const scope = SessionAuthority.scope(session.access.scope)
        if (policy) {
          const granted = typeof policy === 'function' ? policy : await policy.forEntry(session.primaryCall.binding, signal)
          signal.throwIfAborted()
          if (!granted(id)) throw new Error('Observation grant has been withdrawn')
        }
        value = await control.waitSession(scope, target, args.afterRevision as number | undefined, signal,
          (args.until as 'terminal' | 'settled' | undefined) ?? 'terminal')
        break
      }
      case readInput.id:
        if (!resumption) return {continuation: {position: 'input', state: null}, wait: {operation: 'io.read'}}
        if (resumption.operation !== 'io.read') throw new Error('Expected the accepted input')
        value = resumption.message
        break
      case writeOutput.id:
        await ctx.io.write(args.value!)
        break
      case 'timer_delay':
        if (!resumption) return {continuation: {position: 'timer', state: null}, wait: {operation: 'timer.delay', ms: args.ms as number}}
        if (resumption.operation !== 'timer.delay') throw new Error('Expected the accepted timer')
        break
      case 'operation_list': {
        const names = args.bindings as readonly string[] | undefined ?? caller.permittedTools(tool.permissions)
        // The executor can inspect its own model import. An authored tool
        // request sees only the callable imports offered to that routine.
        for (const name of names) caller.target(name, tool.permissions)
        value = caller.operations(names)
        break
      }
      default: throw new Error('Unknown execution operation: ' + (id satisfies never))
    }
    return {status: 'completed', value}
  }

  return executionOperations.map(({requirement, ...operation}) => ({...operation, body: requirement.value,
    executor: {...(operation.id === readInput.id || operation.id === 'timer_delay' ? {proposalsOnly: intrinsicWait} : {}), async execute(ctx) {
      try {return await execute(operation.id, ctx)} catch (error) {return {status: 'failed', value: refusalValue(error)}}
    }}}))
}
