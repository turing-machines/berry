import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Tool, ToolResult } from '../../machine/control/tool.ts'
import { validateInput } from '../../machine/control/tool-definition.ts'
import type { Clock } from '../../machine/control/clock.ts'
import { digest, encode } from '../../machine/memory/value.ts'
import { Workspace, Refusal } from './workspace.ts'

export class Exec implements Tool {
  readonly definition = {
    name: 'exec',
    description: 'Run one executable with an argument array in the workspace. No implicit shell; stdin is closed. Output and time are bounded. Inspect exitCode to judge success.',
    input: { type: 'object' as const, properties: {
      command: { type: 'string' as const }, args: { type: 'array' as const, items: { type: 'string' as const } },
      cwd: { type: 'string' as const }, timeout: { type: 'integer' as const, minimum: 1, maximum: 30_000 },
    }, required: ['command'], additionalProperties: false },
    output: { type: 'object' as const },
  }
  readonly port = { input: false, output: true, limits: { messages: 4096, bytes: 1_048_576, pending: 1 } }
  readonly version: string
  readonly #workspace: Workspace
  readonly #environment: Readonly<Record<string, string>>
  readonly #clock: Clock
  readonly #active = new Map<AbortController, Promise<ToolResult>>()
  readonly #cleanupErrors: Error[] = []
  #closed = false

  constructor(workspace: Workspace, environment: Readonly<Record<string, string>>, clock: Clock) {
    this.#workspace = workspace
    this.#environment = Object.freeze({ ...environment })
    this.#clock = clock
    this.version = digest(encode({ implementation: 2, platform: process.platform, workspace: workspace.version, environment,
      timeout: 30_000, bytes: 65_536, grace: 100, cleanup: 1000 }))
  }

  execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    if (this.#closed) return Promise.reject(new Error('Exec is closed'))
    validateInput(this.definition, args)
    const abort = new AbortController()
    const result = this.#run(args as { command: string; args?: string[]; cwd?: string; timeout?: number },
      { ...call, signal: AbortSignal.any([call.signal, abort.signal]) })
    this.#active.set(abort, result)
    void result.then(() => this.#active.delete(abort), () => this.#active.delete(abort))
    return result
  }

  async close(): Promise<void> {
    this.#closed = true
    const active = [...this.#active]
    for (const [abort] of active) abort.abort()
    await Promise.allSettled(active.map(([, result]) => result))
    if (this.#cleanupErrors.length) throw new Error('Process cleanup could not be confirmed', { cause: this.#cleanupErrors[0] })
  }

  async #run(args: { command: string; args?: string[]; cwd?: string; timeout?: number }, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    let cwd: string
    try { cwd = await this.#workspace.directory(args.cwd ?? '.') }
    catch (error) {
      if (error instanceof Refusal) return { isError: true, content: error.message }
      throw error
    }
    call.signal.throwIfAborted()
    if (!args.command || args.command.includes('\0') || args.args?.some(value => value.includes('\0'))) {
      return { isError: true, content: 'Expected an executable and arguments without NUL bytes' }
    }
    const child = spawn(args.command, args.args ?? [], { cwd, env: this.#environment, shell: false,
      detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let closed = false, timedOut = false, truncated = false, size = 0, sequence = 0
    let failure: Error | undefined, spawnError: Error | undefined
    let stopPromise: Promise<void> | undefined
    const timer = new AbortController()
    const closure = new Promise<void>(resolve => child.once('close', () => {
      closed = true
      resolve()
    }))
    let rejectCleanup!: (error: Error) => void
    const cleanupFailure = new Promise<never>((_, reject) => { rejectCleanup = reject })
    const signalGroup = (signal: NodeJS.Signals) => {
      if (!child.pid) return
      try { process.kill(-child.pid, signal) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    }
    const stop = (): Promise<void> => {
      if (!stopPromise) {
        stopPromise = (async () => {
          if (process.platform === 'win32') {
            if (child.pid && child.exitCode === null && child.signalCode === null) {
              const systemRoot = this.#environment.SystemRoot
              if (!systemRoot) throw new Error('Windows process cleanup requires SystemRoot')
              await new Promise<void>((resolve, reject) => {
                execFile(join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
                  { windowsHide: true, timeout: 3000, maxBuffer: 16384, env: this.#environment }, error => {
                    if (error && child.exitCode === null && child.signalCode === null) reject(new Error('Windows process tree could not be stopped'))
                    else resolve()
                  })
              })
            }
          } else {
            signalGroup('SIGTERM')
            if (child.pid) {
              await this.#clock.wait(100)
              signalGroup('SIGKILL')
            }
          }
          if (!closed) {
            const bound = new AbortController()
            try {
              await Promise.race([closure, this.#clock.wait(1000, bound.signal).then(() => { throw new Error('Process closure not observed') })])
            } finally { bound.abort() }
          }
        })()
        void stopPromise.catch(error => {
          const problem = error instanceof Error ? error : new Error('Process cleanup failed')
          this.#cleanupErrors.push(problem)
          child.stdout.destroy()
          child.stderr.destroy()
          child.unref()
          rejectCleanup(problem)
        })
      }
      return stopPromise
    }
    const output = { stdout: '', stderr: '' }
    const emit = async (stream: 'stdout' | 'stderr', text: string) => {
      if (!text || failure || call.signal.aborted) return
      output[stream] += text
      try { await call.port?.emit({ id: `${call.id}:${++sequence}`, kind: 'message', content: { stream, text } }) }
      catch (error) {
        failure = error instanceof Error ? error : new Error('Output publication failed')
        void stop()
      }
    }
    const streams = (['stdout', 'stderr'] as const).map(async stream => {
      const decoder = new StringDecoder('utf8')
      try {
        for await (const data of child[stream]) {
          const keep = (data as Buffer).subarray(0, Math.max(0, 65_536 - size))
          size += keep.length
          await emit(stream, decoder.write(keep))
          if (keep.length < data.length) {
            truncated = true
            void stop()
          }
        }
        await emit(stream, decoder.end())
      } catch (error) {
        failure = error instanceof Error ? error : new Error('Process output failed')
        void stop()
      }
    })
    child.once('error', error => {
      spawnError = error
      void stop()
    })
    child.once('exit', () => { void stop() })
    const cancel = () => { void stop() }
    call.signal.addEventListener('abort', cancel, { once: true })
    if (call.signal.aborted) cancel()
    void this.#clock.wait(args.timeout ?? 30_000, timer.signal).then(() => {
      if (!closed) {
        timedOut = true
        void stop()
      }
    }, error => {
      if (!timer.signal.aborted) {
        failure = error
        void stop()
      }
    })
    try {
      await Promise.race([closure, cleanupFailure])
      await stop()
      await Promise.all(streams)
      call.signal.throwIfAborted()
      if (failure) throw failure
      if (spawnError) {
        if (child.pid) throw spawnError
        return { isError: true, content: 'Executable could not be started' }
      }
      return { isError: false, content: { ...output, exitCode: child.exitCode, signal: child.signalCode, timedOut, truncated } }
    } finally {
      timer.abort()
      call.signal.removeEventListener('abort', cancel)
    }
  }
}
