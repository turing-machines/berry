import {execFile, type ChildProcess} from 'node:child_process'
import {spawnProcess} from './stdio.ts'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Clock } from '../../runtime/time/clock.ts'
import { Refusal } from '../refusal.ts'
import {terminate, terminationGrace, terminationConfirmation} from './termination.ts'
import {processGroupRunning} from './process-identity.ts'
import {errorText} from '../../utils/error.ts'
import {valuePageBytes} from '../../runtime/memory/value.ts'

import type {Launch, ProcessFragment, ProcessStatus} from './contract.ts'

const outputDrainExpired = new Error('Process output remained open after its group exited')

// A live host handle and bounded observations. Accepted calls remain in History.
export class Process {
  readonly ready: Promise<void>
  readonly done: Promise<void>
  readonly #child: ChildProcess
  readonly #clock: Clock
  readonly #environment: Readonly<Record<string, string>>
  readonly #inputBytes: number
  readonly #ordered: boolean
  readonly #fragments: ProcessFragment[] = []
  readonly #observers = new Set<() => void>()
  readonly #timer = new AbortController()
  readonly #exit: Promise<void>
  readonly #closure: Promise<void>
  readonly #failed: Promise<never>
  readonly #reject: (error: Error) => void
  readonly #cleanup: (() => Promise<void>) | undefined
  #stop: Promise<void> | undefined
  #writes: Promise<unknown> = Promise.resolve()
  #closed = false
  #finished = false
  #ended = false
  #timedOut = false
  #truncated = false
  #failure: Error | undefined
  #cleanupFailure: Error | undefined
  #offset = 0
  #bytes = 0
  #startup: {pending: string} | {line: string} | undefined

  constructor(launch: Launch, environment: Readonly<Record<string, string>>, clock: Clock,
    emit?: (fragment: ProcessFragment) => Promise<void>, filter?: (stream: ProcessFragment['stream']) => {write(text: string): string | Promise<string>; end(): string} | undefined, cleanup?: () => Promise<void>,
    hostEnvironment: Readonly<Record<string, string>> = environment) {
    // Do not launch work whose required tree-cleanup command cannot be located
    // in the explicitly supplied host environment. Never borrow ambient values.
    const systemRoot = Object.entries(hostEnvironment).find(([name]) => name.toUpperCase() === 'SYSTEMROOT')?.[1]
    if (process.platform === 'win32' && !systemRoot) throw new Refusal('Windows process ownership requires SystemRoot before launch')
    this.#clock = clock
    this.#cleanup = cleanup
    // Cleanup belongs to the host owner. A caller's child-environment selection
    // must neither remove this authority nor redirect taskkill to another path.
    this.#environment = systemRoot ? {SystemRoot: systemRoot} : {}
    this.#inputBytes = launch.inputBytes ?? valuePageBytes
    this.#ordered = launch.orderedOutput===true
    this.#startup = launch.startup ? {pending: ''} : undefined
    this.#child = spawnProcess(launch.command, launch.args ?? [], launch.cwd, environment,
      ['pipe', 'pipe', 'pipe'])
    this.ready = new Promise((resolve, reject) => {
      this.#child.once('spawn', resolve)
      this.#child.once('error', error => {
        const hint = (error as NodeJS.ErrnoException).code === 'ENOENT' && /\s/.test(launch.command)
          ? '. exec.command names one executable; pass its arguments in args. For shell syntax, explicitly use command="bash", args=["-lc", "..."] if bash is installed.' : ''
        this.#failure = this.#child.pid === undefined ? new Refusal(error.message + hint, {cause: error}) : error
        reject(this.#failure)
        void this.stop().catch(() => {})
      })
    })
    void this.ready.catch(() => {})
    this.#closure = new Promise(resolve => this.#child.once('close', () => { this.#closed = true; resolve() }))
    let reject!: (error: Error) => void
    this.#failed = new Promise<never>((_, fail) => { reject = fail })
    this.#reject = reject
    this.#child.stdin?.on('error', () => {})
    this.#exit = new Promise(resolve => this.#child.once('exit', () => {
      resolve()
      void this.stop().catch(() => {})
    }))
    const streams = (['stdout', 'stderr'] as const).map(async stream => {
      const pipe = this.#child[stream]
      if (!pipe) return
      const decoder = new StringDecoder('utf8')
      const guard = filter?.(stream)
      const publish = async (chunk: string, end = false) => {
        const filtered = guard ? guard.write(chunk) : chunk
        let text = typeof filtered === 'string' ? filtered : await filtered
        if (end && guard) text += guard.end()
        if (!text || this.#truncated) return
        if (stream === 'stdout' && this.#startup && 'pending' in this.#startup) {
          const end = text.indexOf('\n'), line = this.#startup.pending + (end < 0 ? text : text.slice(0, end))
          if (Buffer.byteLength(line) > 4096) throw new Error('Process startup line exceeds 4096 bytes')
          if (end < 0) {this.#startup = {pending: line}; return}
          this.#startup = {line}
          this.#wake()
          text = text.slice(end + 1)
          if (!text) return
        }
        const available = this.#fragments.length >= 8192 ? 0 : Math.max(0, launch.bytes - this.#bytes)
        if (Buffer.byteLength(text) > available) {
          text = new StringDecoder('utf8').write(Buffer.from(text).subarray(0, available))
          this.#truncated = true
          if (launch.onOutputLimit !== 'truncate') void this.stop().catch(() => {})
        }
        if (!text) return
        this.#bytes += Buffer.byteLength(text)
        const fragment = { stream, text }
        this.#fragments.push(fragment)
        this.#wake()
        await emit?.(fragment)
      }
      try {
        for await (const value of pipe) {
          const data = value as Buffer
          for (let start = 0; start < data.length && !this.#truncated; start += 4096) {
            await publish(decoder.write(data.subarray(start, start + 4096)))
          }
        }
        await publish(decoder.end(), true)
      } catch (error) {
        if (error === outputDrainExpired && launch.onOutputLimit === 'truncate') return
        this.#failure ??= error instanceof Error ? error : new Error('Process output failed')
        void this.stop().catch(() => {})
      }
    })
    if (launch.timeout !== null) void clock.wait(launch.timeout, this.#timer.signal).then(() => {
      if (!this.#finished) { this.#timedOut = true; void this.stop().catch(() => {}) }
    }, error => {
      if (!this.#timer.signal.aborted) {
        this.#failure = error
        void this.stop().catch(() => {})
      }
    })
    const closure = this.#closure, failed = this.#failed
    this.done = (async () => {
      try {
        await Promise.race([closure, failed])
        await this.stop()
        await Promise.all(streams)
        if (this.#failure) throw this.#failure
      } finally {
        this.#timer.abort()
        this.#finished = true
        this.#wake()
      }
    })()
    void this.done.catch(() => {})
  }

  get finished(): boolean { return this.#finished }
  get cleanupFailure(): Error | undefined { return this.#cleanupFailure }
  get cursor(): number { return this.#offset }
  get pid(): number | undefined { return this.#child.pid }
  get startup(): string | undefined {return this.#startup && 'line' in this.#startup ? this.#startup.line : undefined}

  get status(): ProcessStatus {
    const failure = this.#cleanupFailure ?? this.#failure
    return {state: this.#cleanupFailure ? 'unknown' : this.#finished ? 'exited' : 'running',
      exitCode: this.#child.exitCode, signal: this.#child.signalCode, timedOut: this.#timedOut, truncated: this.#truncated,
      ...(failure ? {reason: errorText(failure)} : {})}
  }

  // Recovery records producer positions, independently of consumer read pages.
  *output(after = this.#offset): Generator<ProcessFragment & {cursor: number}> {
    this.#position(after)
    for (let cursor = after; cursor < this.#offset + this.#fragments.length; cursor++)
      yield {...this.#fragments[cursor - this.#offset]!, cursor: cursor + 1}
  }

  read(after = this.#offset) {
    if (this.#finished && this.#failure) throw this.#failure
    const output = { stdout: '', stderr: '' }
    let cursor = after, bytes = 0, ordered = ''
    for (const fragment of this.output(after)) {
      const size = Buffer.byteLength(fragment.text)
      if (bytes + size > valuePageBytes) break
      output[fragment.stream] += fragment.text
      if(this.#ordered)ordered+=fragment.text
      bytes += size
      cursor = fragment.cursor
    }
    return { ...output, ...(this.#ordered ? {output:ordered} : {}), cursor, more: cursor < this.#offset + this.#fragments.length,
      ...this.status, ...(this.startup === undefined ? {} : {startup: this.startup}) }
  }

  // Only an acknowledged consumer may release bytes. Cursors never rewind or
  // silently skip output; finite command sessions retain their existing pages.
  discard(after: number): void {
    this.#position(after)
    for (const fragment of this.#fragments.splice(0, after - this.#offset)) this.#bytes -= Buffer.byteLength(fragment.text)
    this.#offset = after
  }

  #position(after: number): void {
    if (!Number.isSafeInteger(after) || after < this.#offset || after > this.#offset + this.#fragments.length)
      throw new Refusal('Invalid process output cursor')
  }

  async observe(after: number, milliseconds: number, signal: AbortSignal) {
    signal.throwIfAborted()
    const current = this.read(after)
    if (current.cursor !== after || this.#finished || milliseconds === 0) return current
    const lifetime = new AbortController()
    let wake!: () => void
    const changed = new Promise<void>(resolve => { wake = resolve })
    this.#observers.add(wake)
    try {
      await Promise.race([changed, this.#clock.wait(milliseconds, AbortSignal.any([signal, lifetime.signal]))])
      signal.throwIfAborted()
      return this.read(after)
    } finally { this.#observers.delete(wake); lifetime.abort() }
  }

  write(chars: string, end: boolean, signal: AbortSignal): Promise<void> {
    const result = this.#writes.then(async () => {
      signal.throwIfAborted()
      if (!chars && !end) return
      const input = this.#child.stdin
      if (!input) {
        if (chars) throw new Refusal('Process input belongs to its terminal')
        return
      }
      if (Buffer.byteLength(chars) > this.#inputBytes) throw new Refusal(`Process input exceeds ${this.#inputBytes} bytes`)
      if (!chars.isWellFormed()) throw new Refusal('Process input must be valid UTF-8 text')
      // EOF closes an input stream; it delivers no bytes. Closing an already
      // closed stream cannot turn an accepted command into a failed launch.
      if (!chars && (this.#ended || this.#closed || input.destroyed)) return
      if (chars && (this.#ended || this.#closed || this.#stop || input.destroyed)) throw new Refusal('Process stdin is closed. To read output, omit chars and end; use after with the last observed cursor. Do not restart the command to observe it.')
      if (end) this.#ended = true
      await new Promise<void>((resolve, reject) => {
        const abort = () => finish(new Error('Process input aborted; delivery may be partial'))
        const closed = () => finish(new Error('Process closed during input; delivery may be partial'))
        const finish = (error?: Error | null) => {
          signal.removeEventListener('abort', abort)
          this.#child.removeListener('close', closed)
          input.removeListener('error', finish)
          if (error && (chars || signal.aborted || !input.destroyed && !this.#closed)) reject(error)
          else resolve()
        }
        signal.addEventListener('abort', abort, { once: true })
        this.#child.once('close', closed)
        input.once('error', finish)
        if (end) input.end(chars, () => finish())
        else input.write(chars, finish)
      })
    })
    this.#writes = result.catch(() => {})
    return result
  }

  stop(shutdown?: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.#stop) return this.#stop
    this.#stop = Promise.resolve().then(async () => {
      try {
      // The protocol close and automatic leader-exit cleanup share this stop.
      // Descendants may still flush after their leader exits. Join their pipes
      // within the existing grace before signalling the remaining process group.
      if (shutdown && !this.#closed) {
        const lifetime = new AbortController()
        try {await Promise.race([Promise.resolve().then(() => shutdown(lifetime.signal)).catch(() => {}).then(() => this.#closure),
          this.#clock.wait(terminationGrace, lifetime.signal)])}
        catch {} finally {lifetime.abort()}
      }
      const child = this.#child
      let terminationFailure: Error | undefined
      if (process.platform === 'win32') {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          await new Promise<void>(resolve => {
            execFile(join(this.#environment.SystemRoot!, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
              { windowsHide: true, timeout: 3000, maxBuffer: 16384, env: this.#environment }, error => {
                // Windows can report access denied for an already terminating
                // child before Node receives its exit/close notifications. The
                // existing bounded closure join decides completion, not this
                // helper's race with exit. Retain its cause if closure is absent.
                if (error) terminationFailure = new Error('Windows process tree could not be stopped', {cause: error})
                resolve()
              })
          })
        }
      } else if (child.pid) {
        const signal = async (name: NodeJS.Signals | 0): Promise<boolean> => {
          if (name === 0 && process.platform === 'linux') return processGroupRunning(child.pid!)
          try { process.kill(-child.pid!, name); return true }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
            if (process.platform !== 'darwin' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
            // XNU excludes zombies from killpg's eligible members and can
            // report EPERM while our exiting child has not yet been reaped.
            // Join that exact child, then require the group to be absent.
            const lifetime = new AbortController()
            try {
              await Promise.race([this.#exit, this.#clock.wait(1000, lifetime.signal).then(() => {throw error})])
            } finally {lifetime.abort()}
            try {process.kill(-child.pid!, 0)}
            catch (observed) {if ((observed as NodeJS.ErrnoException).code === 'ESRCH') return false}
            throw error
          }
        }
        await terminate(signal, this.#exit, this.#clock)
      }
      if (!this.#closed) {
        const lifetime = new AbortController()
        try {
          await Promise.race([this.#closure, this.#clock.wait(terminationConfirmation, lifetime.signal)])
          if (!this.#closed) {
            if (process.platform === 'win32' || (child.exitCode === null && child.signalCode === null)) {
              throw new Error('Process closure not observed', terminationFailure ? {cause: terminationFailure} : undefined)
            }
            // POSIX group termination and leader exit are confirmed. Another
            // group can still hold a writer. End our bounded read at its prefix.
            this.#truncated = true
            for (const pipe of [child.stdout, child.stderr]) if (pipe && !pipe.destroyed) pipe.destroy(outputDrainExpired)
          }
        } finally { lifetime.abort() }
      }
      } finally {await this.#cleanup?.()}
    })
    void this.#stop.catch(error => {
      this.#failure = error instanceof Error ? error : new Error('Process cleanup failed')
      this.#cleanupFailure = this.#failure
      this.#child.stdout?.destroy()
      this.#child.stderr?.destroy()
      this.#child.stdin?.destroy()
      this.#child.unref()
      this.#reject(this.#failure)
    })
    return this.#stop
  }

  #wake(): void { for (const wake of this.#observers) wake() }
}
