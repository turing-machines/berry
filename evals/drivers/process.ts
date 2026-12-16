import {spawn, spawnSync, type ChildProcessWithoutNullStreams} from 'node:child_process'
import type {TrialContext} from '../scenario.ts'
import {errorText} from '../../utils/error.ts'

export type ProcessResult = Readonly<{code: number | null; signal: string | null; error?: string}>

// Runs a scenario's external client/verifier in its own working directory.
// The enclosing worker supervises the process group; this is not a sandbox.
export class ProcessDriver {
  readonly child: ChildProcessWithoutNullStreams
  readonly done: Promise<ProcessResult>
  #result: ProcessResult | undefined
  #stdout: Buffer[] = []
  #stderr: Buffer[] = []
  #bytes = 0
  #overflow = false
  #eof = false
  private constructor(context: TrialContext, name: string, command: string, args: readonly string[], maxBytes: number, eof: boolean, environment: NodeJS.ProcessEnv) {
    this.#eof = eof
    this.child = spawn(command, args, {cwd: context.workspace, env: environment, stdio: 'pipe'})
    const log = context.log.scope('evaluation'), started = log.time()
    log.emit('debug', 'subject.started', {operation: name, processId: this.child.pid})
    let error: string | undefined
    this.child.once('error', value => { error = errorText(value) })
    const collect = (destination: Buffer[]) => (chunk: Buffer) => {
      this.#bytes += chunk.length
      if (this.#bytes > maxBytes) {
        if (!this.#overflow) log.emit('warn', 'subject.output-overflow', {operation: name, bytes: this.#bytes})
        this.#overflow = true
        this.child.kill('SIGTERM')
      } else destination.push(chunk)
    }
    this.child.stdout.on('data', collect(this.#stdout)); this.child.stderr.on('data', collect(this.#stderr))
    this.done = new Promise(resolve => this.child.once('close', (code, signal) => {
      log.emit(code === 0 && !signal && !error ? 'debug' : 'warn', 'subject.stopped', {operation: name,
        processId: this.child.pid, exitCode: code ?? undefined, reason: signal ?? undefined,
        outcome: code === 0 && !signal && !error ? 'completed' : 'failed', durationMs: log.elapsed(started), bytes: this.#bytes})
      this.#result = {code, signal, ...(error ? {error} : {})}; resolve(this.#result)
    }))
    context.defer(name, () => this.stop())
    context.collect(name, async () => {
      await this.stop()
      await context.evidence.json(`${name}/exit`, this.#result)
      await context.evidence.text(`${name}/stdout`, Buffer.concat(this.#stdout).toString())
      await context.evidence.text(`${name}/stderr`, Buffer.concat(this.#stderr).toString())
      if (this.#overflow) await context.evidence.gap(name + ': process diagnostic allowance exceeded')
    })
  }
  static async start(context: TrialContext, name: string, command: string, args: readonly string[] = [], maxBytes = 8_388_608, eof = false, environment: NodeJS.ProcessEnv = process.env) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid process driver options')
    context.signal.throwIfAborted()
    await context.evidence.json(`${name}/invocation`, {command, args, cwd: context.workspace, maxBytes})
    return new ProcessDriver(context, name, command, args, maxBytes, eof, environment)
  }
  async wait(signal: AbortSignal): Promise<ProcessResult> {
    signal.throwIfAborted()
    let abort!: () => void
    try {
      return await Promise.race([this.done, new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, {once: true})
      })])
    } finally { signal.removeEventListener('abort', abort) }
  }
  async stop(): Promise<void> {
    if (this.#result) return
    if (this.#eof) this.child.stdin.end()
    else this.child.kill('SIGTERM')
    const timer = setTimeout(() => {
      if (this.#result || !this.child.pid) return
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], {stdio: 'ignore'})
      else this.child.kill('SIGKILL')
    }, 5000)
    try { await this.done } finally { clearTimeout(timer) }
  }
}
