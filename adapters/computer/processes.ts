import type { Clock } from '../../runtime/time/clock.ts'
import {isDigest} from '../../runtime/memory/reference.ts'
import {Content} from '../../runtime/memory/content.ts'
import { Refusal } from '../refusal.ts'
import type {Workspace} from '../workspace/workspace.ts'
import {maxObservationWait} from './process-contract.ts'
import type {Command, CommandOutput, Environment, Input, OwnedLaunch, ProcessExecutor, ProcessHandle, ProcessFragment} from '../process/contract.ts'
import {valuePageBytes, type Value} from '../../runtime/memory/value.ts'
import {ProcessAbsent} from './owner.ts'
import {ProcessOwners} from './process-owners.ts'
import {interrupted} from '../../utils/promise.ts'
import {Semaphore, type Admission} from '../../utils/semaphore.ts'

// The local process owner uses this contract. Third-party process
// resources are not required to implement authenticated local owner journals.
interface CommandComputer extends Pick<ProcessExecutor, 'start'> {
  readonly durable: boolean
  readonly sandboxed: boolean
  own(id: string, launch: OwnedLaunch, added?: Environment, signal?: AbortSignal, cleanup?: string, source?: Value): Promise<ProcessHandle>
  attach(id: string, matchesVersion?: (version: string) => boolean): Promise<ProcessHandle>
}
type CommandWorkspace = Pick<Workspace, 'directory'> & Partial<Pick<Workspace, 'namespace'>>

export type CommandInvocation = Readonly<{id: string; signal: AbortSignal; sessionId?: string; admit?: Admission; workspace?: CommandWorkspace;
  progress?: (update: Readonly<{phase: 'running'; bytes?: number; detail?: string}>) => void;
  port?: {emit(message: {id: string; kind: 'message'; content: ProcessFragment}): Promise<void>}}>
type CommandResult = Readonly<{isError: false; content: CommandOutput} | {isError: true; content: string}>
type ProcessEntry = Readonly<{ process: ProcessHandle; cwd: string; deadline: number }>
const exited = (process: ProcessHandle) => process.finished && !process.cleanupFailure && process.status.state === 'exited'

// Reject an oversized write before launch, attachment or acknowledging output.
function admitInput(text: string | undefined, refusal: string) {
  if (text && Buffer.byteLength(text) > valuePageBytes)
    throw new Refusal(`Process input exceeds ${valuePageBytes} UTF-8 bytes. ${refusal}`)
}

// The host owns yielded processes. A tool invocation only owns its bounded wait.
export class Processes {
  static yields(input: Command): boolean {return input.yield_time_ms !== undefined}

  static identify(call: string): string {return new Content(call, Number.MAX_SAFE_INTEGER).ref}
  readonly #workspace: CommandWorkspace
  readonly #computer: CommandComputer
  readonly #clock: Clock
  readonly #processes = new Map<string, ProcessEntry>()
  readonly #recovering = new Map<string, Promise<ProcessEntry>>()
  readonly #live = new Map<ProcessHandle, () => void>()
  // A workstation shares a finite command pool. Isolated placements admit their
  // own work. Both keep the same liveness accounting and scheduler admission.
  readonly #slots: Semaphore
  // Commands still running; a host keeps them alive rather than sleeping.
  get live(): number {return this.#slots.used}
  readonly #operations = new Map<AbortController, Promise<CommandResult>>()
  #closed = false

  constructor(workspace: CommandWorkspace, clock: Clock, computer: CommandComputer) {
    this.#slots = new Semaphore(computer.sandboxed ? Infinity : ProcessOwners.maxCommands)
    this.#workspace = workspace
    this.#computer = computer
    this.#clock = clock
  }

  // The same opaque application scope names both the live handle and its
  // durable owner. A supplied process ID cannot select another scope's process.
  #key(id: string, scope: string | undefined): string {return scope === undefined ? id : new Content([scope, id], Number.MAX_SAFE_INTEGER).ref}

  observe(callId: string, scope?: string) {
    const process_id = Processes.identify(callId), entry = this.#processes.get(this.#key(process_id, scope))
    if (entry) return {process_id, deadline: entry.deadline, ...entry.process.status}
  }

  owns(process: string, session: string): boolean {
    return this.#processes.has(this.#key(process, session))
  }

  #track(process: ProcessHandle, release: () => void) {
    this.#live.set(process, release)
    // Losing a connection or releasing an observer does not return OS capacity.
    // Only terminal evidence or adoption by a new observer transfers this slot.
    const settled = () => {if (exited(process)) this.#untrack(process)}
    void process.done.then(settled, settled)
  }
  #untrack(process: ProcessHandle) {
    this.#live.get(process)?.()
    this.#live.delete(process)
  }
  #failure(): Error | undefined {
    for (const process of this.#live.keys()) {
      if (exited(process)) this.#untrack(process)
      else if (process.cleanupFailure) return process.cleanupFailure
    }
  }

  exec(args: Command, ctx: CommandInvocation, scope?: string): Promise<CommandResult> {
    return this.#invoke(ctx, async signal => {
      const wait = this.#wait(args.yield_time_ms)
      if (!args.command || args.command.includes('\0') || args.args?.some(value => value.includes('\0'))) throw new Refusal('Expected an executable and arguments without NUL bytes')
      admitInput(args.stdin, 'The command did not start.')
      const interactive = Processes.yields(args)
      if (args.application && (!interactive || !this.#computer.durable)) throw new Refusal('Publishing an application requires a yielded, owned process')
      // A shorter observation must never shorten the command’s own deadline.
      const timeout = args.timeout ?? (interactive ? 120000 : 30000)
      const workspace = scope === undefined ? ctx.workspace ?? this.#workspace : await this.#workspace.namespace?.(scope, signal)
      if (!workspace) throw new Refusal('Computer has no scoped workspace')
      const cwd = await workspace.directory(args.cwd ?? '.')
      signal.throwIfAborted()
      if (this.#closed) throw new Refusal('Computer is closed')
      if (this.#failure()) throw new Refusal('Process cleanup could not be confirmed. No new process was started.')
      const release = await this.#slots.acquire(signal, ctx.admit).catch(error => {
        if (!signal.aborted) throw error
        throw new Refusal(this.#closed ? 'Computer closed before this command started' : 'Cancelled while waiting for a process slot; the command did not start')
      })
      let sequence = 0
      let deadline = this.#clock.now() + timeout
      const process_id = Processes.identify(ctx.id)
      const key = this.#key(process_id, ctx.sessionId ?? scope)
      let process: ProcessHandle
      const launch: OwnedLaunch = {command: args.command, ...(args.application && {application: true}), ...(args.args ? {args: args.args} : {}), cwd, timeout,
        bytes: valuePageBytes, onOutputLimit: 'truncate'}
      try {
        // Unknown cleanup blocks another launch, never the observation or stop
        // that can resolve it. Check after queue admission, before any effect.
        const failure = this.#failure()
        if (failure) throw new Refusal(`Process cleanup could not be confirmed: ${failure.message}. No new process was started.`)
        // Session-bound calls recover their original journal after a lost reply.
        const owned = interactive || (ctx.sessionId !== undefined && this.#computer.durable)
        process = owned ? await this.#computer.own(key, launch, args.environment, signal, undefined, {kind: 'call', call: ctx.id})
        : await this.#computer.start(launch, args.environment, async fragment => {
        signal.throwIfAborted()
        await ctx.port?.emit({ id: `${ctx.id}:${++sequence}`, kind: 'message', content: fragment })
      }, signal, {kind: 'call', call: ctx.id})} catch (error) {release(); throw error}
      this.#track(process, release)
      const abort = () => { void process.stop().catch(() => {}) }
      signal.addEventListener('abort', abort, { once: true })
      try {
        await process.ready
        deadline = process.context?.deadline ?? deadline
        signal.throwIfAborted()
        if (!interactive || args.stdin) await process.write(args.stdin ?? '', !interactive, signal)
        if (!interactive) {
          const liveStop = new AbortController()
          const watching = ctx.progress ? (async () => {
            const watchSignal = AbortSignal.any([signal, liveStop.signal])
            let cursor = 0, lastAt = 0
            while (!watchSignal.aborted && !process.finished) {
              try {
                const page = await process.observe(cursor, 250, watchSignal)
                if (page.cursor > cursor) {
                  cursor = page.cursor
                  const nowMs = performance.now()
                  if (nowMs - lastAt >= 200) {
                    lastAt = nowMs
                    const chunk = [page.stdout, page.stderr].filter(Boolean).join('\n')
                    const tail = chunk.split(/\r?\n/).map(line => line.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim()).filter(Boolean).at(-1)
                    ctx.progress?.({phase: 'running', bytes: cursor, ...(tail ? {detail: tail.slice(0, 128)} : {})})
                  }
                }
                if (page.state !== 'running') break
              } catch {break}
            }
          })() : undefined
          try {await process.done} finally {liveStop.abort(); await watching?.catch(() => {})}
          signal.throwIfAborted()
          const result = await this.#result(process, signal)
          if (!result) throw new Error('Process termination could not be confirmed')
          return result
        }
        const page = await process.observe(0, wait, signal)
        signal.throwIfAborted()
        this.#processes.set(key, { process, cwd, deadline })
        return { isError: false, content: { process_id, cwd, deadline, ...page } }
      } catch (error) {
        await process.stop()
        await process.done.catch(() => {})
        signal.throwIfAborted()
        throw error
      } finally {
        signal.removeEventListener('abort', abort)
        if (!interactive && process.finished && !process.cleanupFailure) await process.release?.()
      }
    })
  }

  write(args: Input, ctx: CommandInvocation, scope?: string): Promise<CommandResult> {
    return this.#invoke(ctx, async signal => {
      const wait = this.#wait(args.yield_time_ms)
      admitInput(args.chars, 'No input was sent.')
      const key = this.#key(args.process_id, ctx.sessionId ?? scope)
      let entry = this.#processes.get(key)
      if ((!entry || entry.process.cleanupFailure) && this.#computer.durable && isDigest(args.process_id)) {
        let recovering = this.#recovering.get(key)
        if (!recovering) {
          recovering = (async () => {
            const process = await this.#computer.attach(key)
            if (!process.context || process.context.deadline === null) {
              await process.release?.()
              throw new Refusal('This identity has no process deadline')
            }
            const previous = this.#processes.get(key)
            const recovered = {process, cwd: process.context.cwd, deadline: process.context.deadline}
            const release = exited(process) ? () => {} : this.#slots.occupy()
            this.#processes.set(key, recovered)
            if (previous) this.#untrack(previous.process)
            this.#track(process, release)
            return recovered
          })()
          this.#recovering.set(key, recovering)
        }
        try {entry = await recovering} finally {this.#recovering.delete(key)}
      }
      if (!entry) throw new Refusal('Unknown process_id in this execution scope. The process was not restarted.')
      const process = entry.process, after = args.after ?? process.cursor
      // Validate the cursor before a side effect. A plain observation validates it in observe.
      if (args.chars || args.end || args.terminate || args.until) await process.read(after)
      if (args.discard && after > 0) await process.discard(after)
      if (args.terminate && (args.chars || args.end)) throw new Refusal('Termination cannot include process input')
      if (args.terminate) { await process.stop(); await process.done }
      else if (args.chars || args.end) await process.write(args.chars ?? '', args.end ?? false, signal)
      if (args.until === 'exit') await interrupted(process.done, signal)
      const page = await process.observe(after, wait, signal)
      return { isError: false, content: { process_id: args.process_id, cwd: entry.cwd, deadline: entry.deadline, ...page } }
    })
  }

  async #result(process: ProcessHandle, signal: AbortSignal): Promise<CommandResult | null> {
    signal.throwIfAborted()
    if (!exited(process)) return null
    if (process.status.reason) return process.status.refused ? {isError: true, content: process.status.reason} : null
    let page = await process.read(), stdout = page.stdout, stderr = page.stderr
    while (page.more) {
      signal.throwIfAborted()
      page = await process.read(page.cursor)
      stdout += page.stdout
      stderr += page.stderr
    }
    return {isError: false, content: {stdout, stderr, exitCode: page.exitCode, signal: page.signal,
      timedOut: page.timedOut, truncated: page.truncated}}
  }

  // Publication resolves the scoped owner afresh. Observing a site must never
  // launch a replacement or adopt a neighbouring session's process.
  async application(id: string, session: string) {
    if (!isDigest(id)) throw new Refusal('Invalid application process ID')
    const process = await this.#computer.attach(this.#key(id, session))
    if (!process.context?.application || process.finished || process.status.state !== 'running') {
      await process.release?.()
      throw new Refusal('The original application process is unavailable')
    }
    return {id: process.context.application, process}
  }

  async lookup(callId: string, scope: string, signal: AbortSignal): Promise<CommandResult | null> {
    const key = this.#key(Processes.identify(callId), scope)
    const process = await this.#computer.attach(key)
    try {return await this.#result(process, signal)} finally {await process.release?.()}
  }

  async release(callId: string, scope?: string, matchesVersion?: (version: string) => boolean): Promise<void> {
    const id = this.#key(Processes.identify(callId), scope)
    const resident = matchesVersion ? undefined : this.#processes.get(id)?.process
    const process = resident ?? (this.#computer.durable ? await this.#computer.attach(id, matchesVersion).catch(error => {
      if (error instanceof ProcessAbsent) return undefined
      throw error
    }) : undefined)
    if (!process) return
    try {
      if (!exited(process)) {
        await process.stop()
        await process.done.catch(error => {if (!exited(process)) throw error})
      }
    } finally {
      if (exited(process)) this.#untrack(process)
      await process.release?.()
    }
  }

  async resident(callId: string, scope?: string): Promise<boolean> {
    const id = this.#key(Processes.identify(callId), scope), held = this.#processes.get(id)?.process
    if (held) return !exited(held)
    if (!this.#computer.durable) throw new Refusal('The original command owner cannot be inspected')
    try {
      const process = await this.#computer.attach(id)
      try {return !exited(process)} finally {await process.release?.()}
    } catch (error) {
      if (error instanceof ProcessAbsent) return false
      throw error
    }
  }

  #wait(milliseconds = 1000): number {
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) throw new Refusal('Wait must be a nonnegative safe integer')
    // This is an upper bound on one observation, never a requested process
    // lifetime. Returning earlier preserves that contract and releases the slot.
    return Math.min(milliseconds, maxObservationWait)
  }

  #invoke(ctx: CommandInvocation, operation: (signal: AbortSignal) => Promise<CommandResult>): Promise<CommandResult> {
    if (this.#closed) return Promise.reject(new Error('Computer is closed'))
    const abort = new AbortController(), signal = AbortSignal.any([ctx.signal, abort.signal])
    const result = (async (): Promise<CommandResult> => {
      signal.throwIfAborted()
      try { return await operation(signal) }
      catch (error) {
        if (error instanceof Refusal || error instanceof ProcessAbsent) return { isError: true, content: error.message }
        throw error
      } finally {
        // Launch and recovery share retention; live or uncertain owners stay.
        for (const [key, entry] of this.#processes) {
          if (this.#processes.size <= 32) break
          if (exited(entry.process)) this.#processes.delete(key)
        }
      }
    })()
    this.#operations.set(abort, result)
    void result.then(() => this.#operations.delete(abort), () => this.#operations.delete(abort))
    return result
  }

  async close(): Promise<void> {
    this.#closed = true
    const operations = [...this.#operations]
    for (const [abort] of operations) abort.abort()
    // Join admission and recovery before collecting handles: a late attachment
    // belongs to this close too, even though it launched nothing new.
    await Promise.allSettled(operations.map(([, result]) => result))
    const stopped = await Promise.allSettled([...this.#live.keys()].map(async process => {
      await process.stop()
      await process.done.catch(() => {})
    }))
    this.#processes.clear()
    const failure = this.#failure() ?? stopped.find(result => result.status === 'rejected')?.reason
    if (failure) throw new Error('Process cleanup could not be confirmed', { cause: failure })
  }
}
