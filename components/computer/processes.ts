import type { Clock } from '../../machine/control/clock.ts'
import type { Tool, ToolResult } from '../../machine/control/tool.ts'
import { address, digest, encode } from '../../machine/memory/value.ts'
import { Workspace, Refusal } from '../../adapters/workspace/workspace.ts'
import type { ProcessHandle, ProcessExecutor } from '../../machine/computer.ts'
import type {CommandComputer} from './contract.ts'
import type {Environment} from '../../machine/secrets.ts'
import {Semaphore} from '../../utils/semaphore.ts'

type Invocation = Parameters<Tool['execute']>[1]
export type Command = Readonly<{ command: string; args?: readonly string[]; cwd?: string; environment?: Environment; timeout?: number; yield_time_ms?: number }>
export type Input = Readonly<{ session_id: string; chars?: string; end?: boolean; terminate?: boolean; after?: number; yield_time_ms?: number }>
type CommandSession = Readonly<{ process: ProcessHandle; cwd: string; deadline: number }>

// The host owns yielded processes. A tool invocation only owns its bounded wait.
export class Processes {
  static readonly maxWait = 30000
  readonly version: string
  get platform() {return this.#computer.platform}
  get runtime() {return this.#computer.runtime}
  get description() {return this.#computer.description}
  readonly #workspace: Workspace
  readonly #computer: CommandComputer & ProcessExecutor
  readonly #clock: Clock
  readonly #sessions = new Map<string, CommandSession>()
  readonly #recovering = new Map<string, Promise<CommandSession>>()
  readonly #live = new Set<ProcessHandle>()
  // At most eight processes run at once. A command beyond them waits for a
  // slot in arrival order rather than being refused, so a batch of parallel
  // calls completes; its cancellation (including the execution deadline)
  // or close ends the wait before any process starts.
  readonly #slots = new Semaphore(8)
  // Commands still running; a host keeps them alive rather than sleeping.
  get live(): number {return this.#slots.used}
  readonly #operations = new Map<AbortController, Promise<ToolResult>>()
  readonly #failures: Error[] = []
  #closed = false

  constructor(workspace: Workspace, clock: Clock, computer: CommandComputer & ProcessExecutor) {
    this.#workspace = workspace
    this.#computer = computer
    this.#clock = clock
    this.version = digest(encode({ implementation: 3, platform: this.platform, runtime: this.runtime, workspace: workspace.version, computer: computer.version, durable: computer.durable,
      timeout: 900000, finiteTimeout: 30000, maxWait: Processes.maxWait, bytes: 1048576, finiteBytes: 65536, capacity: 8, retained: 32, grace: 100, cleanup: 1000 }))
  }

  exec(args: Command, call: Invocation): Promise<ToolResult> {
    return this.#invoke(call, async signal => {
      const wait = this.#wait(args.yield_time_ms)
      if (!args.command || args.command.includes('\0') || args.args?.some(value => value.includes('\0'))) throw new Refusal('Expected an executable and arguments without NUL bytes')
      const interactive = args.yield_time_ms !== undefined
      const timeout = args.timeout ?? (interactive ? 120000 : 30000)
      const yielded = interactive || timeout > 30000
      const cwd = await this.#workspace.directory(args.cwd ?? '.')
      signal.throwIfAborted()
      if (this.#closed) throw new Refusal('Computer is closed')
      const release = await this.#slots.acquire(signal).catch(error => {
        if (!signal.aborted) throw error
        throw new Refusal(this.#closed ? 'Computer closed before this command started' : 'Cancelled while waiting for a process slot; the command did not start')
      })
      let sequence = 0
      let deadline = this.#clock.now() + timeout
      const session_id = address(call.id)
      let process: ProcessHandle
      const launch = {command: args.command, ...(args.args ? {args: args.args} : {}), cwd, timeout, bytes: yielded ? 1048576 : 65536}
      try {process = yielded ? await this.#computer.own('command:' + session_id, launch, args.environment, signal)
        : await this.#computer.start(launch, args.environment, async fragment => {
        signal.throwIfAborted()
        await call.port?.emit({ id: `${call.id}:${++sequence}`, kind: 'message', content: fragment })
      }, signal)} catch (error) {release(); throw error}
      this.#live.add(process)
      const settled = () => { this.#live.delete(process); release(); if (process.cleanupFailure) this.#failures.push(process.cleanupFailure) }
      void process.done.then(settled, settled)
      const abort = () => { void process.stop().catch(() => {}) }
      signal.addEventListener('abort', abort, { once: true })
      try {
        await process.ready
        deadline = process.context?.deadline ?? deadline
        signal.throwIfAborted()
        if (!interactive) await process.write('', true, signal)
        if (!yielded) {
          await process.done
          signal.throwIfAborted()
          let page = await process.read(), stdout = page.stdout, stderr = page.stderr
          while (page.more) { page = await process.read(page.cursor); stdout += page.stdout; stderr += page.stderr }
          return { isError: false, content: { stdout, stderr, exitCode: page.exitCode, signal: page.signal,
            timedOut: page.timedOut, truncated: page.truncated } }
        }
        const page = await process.observe(0, wait, signal)
        signal.throwIfAborted()
        // Old completed handles may be evicted; a live process is never evicted.
        while (this.#sessions.size >= 32) {
          const ended = [...this.#sessions].find(([, session]) => session.process.finished)
          if (!ended) throw new Refusal('Retained process capacity reached')
          this.#sessions.delete(ended[0])
        }
        this.#sessions.set(session_id, { process, cwd, deadline })
        return { isError: false, content: { session_id, cwd, deadline, ...page } }
      } catch (error) {
        await process.stop()
        await process.done.catch(() => {})
        signal.throwIfAborted()
        throw error
      } finally { signal.removeEventListener('abort', abort) }
    })
  }

  write(args: Input, call: Invocation): Promise<ToolResult> {
    return this.#invoke(call, async signal => {
      const wait = this.#wait(args.yield_time_ms)
      let session = this.#sessions.get(args.session_id)
      if (!session && this.#computer.durable && /^sha256:[a-f0-9]{64}$/.test(args.session_id)) {
        let recovering = this.#recovering.get(args.session_id)
        if (!recovering) {
          recovering = (async () => {
            const process = await this.#computer.attach('command:' + args.session_id)
            if (!process.context || process.context.deadline === null) throw new Refusal('This identity is not a finite command session')
            const recovered = {process, cwd: process.context.cwd, deadline: process.context.deadline}
            this.#sessions.set(args.session_id, recovered)
            if (!process.finished) {
              this.#live.add(process)
              const release = this.#slots.occupy()
              void process.done.finally(() => {this.#live.delete(process); release()}).catch(() => {})
            }
            return recovered
          })()
          this.#recovering.set(args.session_id, recovering)
        }
        try {session = await recovering} finally {this.#recovering.delete(args.session_id)}
      }
      if (!session) throw new Refusal('Unknown process session; it may have expired or the host restarted. Do not assume the command completed or retry its effects.')
      const after = args.after ?? 0, process = session.process
      await process.read(after)
      if (args.terminate && (args.chars || args.end)) throw new Refusal('Termination cannot include process input')
      if (args.terminate) { await process.stop(); await process.done }
      else await process.write(args.chars ?? '', args.end ?? false, signal)
      const page = await process.observe(after, wait, signal)
      return { isError: false, content: { session_id: args.session_id, cwd: session.cwd, deadline: session.deadline, ...page } }
    })
  }

  // A command session ends with the session whose call started it; a call that
  // started none, or whose process already ended, leaves nothing to stop.
  async release(callId: string): Promise<void> {
    const id = address(callId)
    const process = this.#sessions.get(id)?.process ?? (this.#computer.durable ? await this.#computer.attach('command:' + id).catch(() => undefined) : undefined)
    if (!process || process.finished) return
    await process.stop()
    await process.done.catch(() => {})
  }

  #wait(milliseconds = 1000): number {
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) throw new Refusal('Wait must be a nonnegative safe integer')
    // This is an upper bound on one observation, never a requested process
    // lifetime. Returning earlier preserves that contract and releases the slot.
    return Math.min(milliseconds, Processes.maxWait)
  }

  #invoke(call: Invocation, operation: (signal: AbortSignal) => Promise<ToolResult>): Promise<ToolResult> {
    if (this.#closed) return Promise.reject(new Error('Computer is closed'))
    if (this.#failures.length) return Promise.resolve({ isError: true,
      content: `Process cleanup could not be confirmed: ${this.#failures[0]!.message}. No operation was performed.` })
    const abort = new AbortController(), signal = AbortSignal.any([call.signal, abort.signal])
    const result = (async () => {
      signal.throwIfAborted()
      try { return await operation(signal) }
      catch (error) {
        if (error instanceof Refusal) return { isError: true, content: error.message }
        throw error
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
    await Promise.allSettled([...this.#live].map(async process => { await process.stop(); await process.done }))
    await Promise.allSettled(operations.map(([, result]) => result))
    this.#sessions.clear()
    if (this.#failures.length) throw new Error('Process cleanup could not be confirmed', { cause: this.#failures[0] })
  }
}
