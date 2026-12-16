import {delimiter, dirname} from 'node:path'
import {SystemClock} from '../clock/system.ts'
import {externalStoragePath} from '../files/physical-path.ts'
import {accountVariables, systemEnvironment, type RuntimeEnvironment} from '../secrets/environment.ts'
import type {SessionWorkspace, Workspace} from '../workspace/workspace.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import type {Schema} from '../../runtime/linking/contract.ts'
import type {Executor} from '../../runtime/control/executor.ts'
import {receiptUnavailable, type Outcome} from '../../runtime/control/outcome.ts'
import {ProcessAbsent} from './owner.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {Logger} from '../../utils/log.ts'
import {LocalComputerResource} from './resource.ts'
import type {Computer} from './computer.ts'
import {Refusal} from '../refusal.ts'
import {DockerSandboxResource} from '../sandbox/resource.ts'
import {Processes} from './processes.ts'
import type {Command, Input} from '../process/contract.ts'
import {commandContract, processInputContract} from './process-contract.ts'

// Both operations address the same OS owner. The session supplied by Control
// scopes process IDs; a model cannot select another execution's processes.
export function localCommands(workspace: Workspace, directory: string, log?: Logger, sandbox?: DockerSandboxResource, secrets?: RuntimeEnvironment, processSecrets?: ConstructorParameters<typeof LocalComputerResource>[3], workspaceFor?: SessionWorkspace) {
  const storage = externalStoragePath(workspace.root, directory), clock = new SystemClock()
  const env = systemEnvironment(process.env, sandbox ? [] : accountVariables)
  // Local commands can use the bundled Node even on a machine without a system installation.
  if (!sandbox) env.PATH = [env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter)
  const computer = new LocalComputerResource(commandContract.id, env, clock, processSecrets, sandbox, storage, workspace, undefined, log, secrets)
  return computerCommands(computer, log, workspaceFor)
}

type Selection = Readonly<{computer: Computer; input: Value; workspaceFor?: SessionWorkspace | undefined}>
type Select = (input: Value, session: string, signal: AbortSignal) => Selection | null | Promise<Selection | null>

// Placement selects the receiver. Process dispatch, receipt lookup and release
// all use the same admitted operands and original session.
export function commandFacilities(select: Select, version: string, log?: Logger, receiver?: Schema, localOwners = false) {
  const pending = new WeakMap<AbortSignal, Promise<void>>()
  const binding = (contract: typeof commandContract | typeof processInputContract): readonly [string, BindingDefinition] => {
    const kind = contract.id
    const body = (version: string) => ({kind, version})
    const releaseRetained = async (call: Parameters<NonNullable<Executor['releaseRetained']>>[0], signal: AbortSignal, matchesVersion?: (version: string) => boolean) => {
      signal.throwIfAborted()
      if (call.threadEnded) return
      if (!Processes.yields(call.input as Command) && call.outcome && ['completed', 'failed'].includes(call.outcome.status)) return
      const selected = await select(call.input, call.sessionId, signal)
      await selected?.computer.processes.release(call.id, call.sessionId, matchesVersion)
    }
    const input = receiver ? {...contract.input, properties: {...contract.input.properties, computer: receiver},
      required: [...contract.input.required, 'computer']} : contract.input
    return [new Content({kind}, 1024).ref, {...contract, input, body: body(version), executor: {
      async execute(ctx) {
        log?.emit('trace', kind, {callId: ctx.id})
        let computer: Computer | undefined
        const work = (async (): Promise<Outcome> => {
          const selected = await select(ctx.input, ctx.sessionId, ctx.signal)
          if (!selected) return {status: 'failed', value: 'Computer unavailable to this session'}
          computer = selected.computer
          try {
            const value = kind === commandContract.id
              ? await computer.exec(selected.input as Command, selected.workspaceFor ? {...ctx, workspace: await selected.workspaceFor(ctx.sessionId, ctx.signal)} : ctx)
              : await computer.writeStdin(selected.input as Input, ctx)
            return {status: 'completed', value}
          } catch (error) {
            if (error instanceof Refusal) return {status: 'failed', value: error.message}
            throw error
          }
        })()
        const settled = work.then(() => {}, () => kind === commandContract.id ? computer?.processes.release(ctx.id, ctx.sessionId) : undefined)
        void settled.catch(() => {})
        pending.set(ctx.signal, settled)
        return work
      },
      async release(lifetime, signal) {
        signal.throwIfAborted()
        try {await pending.get(lifetime)} finally {pending.delete(lifetime)}
      },
      ...(kind === commandContract.id && {
        async lookup(id, input, signal, original) {
          if (Processes.yields(input as Command)) return null
          const selected = await select(input, original.sessionId, signal)
          if (!selected) return null
          try {
            const reply = await selected.computer.processes.lookup(id, original.sessionId, signal)
            return reply && {status: reply.isError ? 'failed' : 'completed', value: reply.content}
          } catch (error) {
            if (error instanceof ProcessAbsent) return localOwners ? receiptUnavailable : null
            throw error
          }
        },
        releaseRetained,
        ...(localOwners && {restoreRelease: (ref: string): NonNullable<Executor['releaseRetained']> =>
          (call, signal) => releaseRetained(call, signal, version => new Content(body(version), 1024).ref === ref)}),
      }),
    }}]
  }
  return [binding(commandContract), binding(processInputContract)]
}

export function computerCommands<C extends Computer>(computer: C, log?: Logger, workspaceFor?: SessionWorkspace) {
  const facilities = commandFacilities(input => ({computer, input, workspaceFor}), computer.version, log, undefined, computer instanceof LocalComputerResource && computer.localProcessOwners)
  return {computer, facilities, owns: (id: string, session: string) => computer.processes.owns(id, session), async application(id: string, session: string) {
    const endpoint = computer.applicationEndpoint?.bind(computer)
    if (!endpoint) throw new Refusal('This Computer cannot publish application processes')
    const owner = await computer.processes.application(id, session)
    return {instance: owner.id, done: owner.process.done, release: () => owner.process.release?.(),
      endpoint: (signal: AbortSignal) => endpoint(owner.id, signal)}
  }}
}
