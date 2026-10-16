import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Clock } from '../../machine/control/clock.ts'
import { Refusal } from '../../adapters/workspace/workspace.ts'

type Fragment = Readonly<{ stream: 'stdout' | 'stderr'; text: string }>
import type {Launch} from '../../machine/computer.ts'
// A live host handle and bounded observations. Accepted calls remain in History.
export class Process {
  readonly ready: Promise<void>
  readonly done: Promise<void>
  readonly #child: ChildProcessWithoutNullStreams
  readonly #clock: Clock
  readonly #environment: Readonly<Record<string, string>>
  readonly #inputBytes: number
  readonly #ordered: boolean
  readonly #fragments: Fragment[] = []
  readonly #observers = new Set<() => void>()
  readonly #timer = new AbortController()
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
  #diagnostics = ''

  constructor(launch: Launch, environment: Readonly<Record<string, string>>, clock: Clock,
    emit?: (fragment: Fragment) => Promise<void>, filter?: () => {write(text: string): string; end(): string}, cleanup?: () => Promise<void>,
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
    this.#inputBytes = launch.inputBytes ?? 65536
    this.#ordered = launch.orderedOutput===true
    this.#child = spawn(launch.command, launch.args ?? [], { cwd: launch.cwd, env: environment,
      shell: false, detached: process.platform !== 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.ready = new Promise((resolve, reject) => {
      this.#child.once('spawn', resolve)
      this.#child.once('error', error => {
        const hint = (error as NodeJS.ErrnoException).code === 'ENOENT' && /\s/.test(launch.command)
          ? '. exec.command names one executable; pass its arguments in args. For shell syntax, explicitly use command="bash", args=["-lc", "..."] if bash is installed.' : ''
        this.#failure = this.#child.pid === undefined ? new Refusal(error.message + hint) : error
        reject(this.#failure)
        void this.stop().catch(() => {})
      })
    })
    void this.ready.catch(() => {})
    this.#closure = new Promise(resolve => this.#child.once('close', () => { this.#closed = true; resolve() }))
    let reject!: (error: Error) => void
    this.#failed = new Promise<never>((_, fail) => { reject = fail })
    this.#reject = reject
    this.#child.stdin.on('error', () => {})
    this.#child.once('exit', () => { void this.stop().catch(() => {}) })
    const streams = (['stdout', 'stderr'] as const).map(async stream => {
      const decoder = new StringDecoder('utf8')
      const guard = filter?.()
      const publish = async (text: string) => {
        if (!text || this.#truncated) return
        if (this.#fragments.length >= 8192) { this.#truncated = true; void this.stop().catch(() => {}); return }
        const available = Math.max(0, launch.bytes - this.#bytes), bytes = Buffer.from(text)
        if (bytes.length > available) {
          text = new StringDecoder('utf8').write(bytes.subarray(0, available))
          this.#truncated = true
          void this.stop().catch(() => {})
        }
        if (!text) return
        this.#bytes += Buffer.byteLength(text)
        const fragment = { stream, text }
        if (stream === 'stderr') this.#diagnostics = (this.#diagnostics + text).slice(-1024)
        this.#fragments.push(fragment)
        this.#wake()
        await emit?.(fragment)
      }
      try {
        for await (const value of this.#child[stream]) {
          const data = value as Buffer
          for (let start = 0; start < data.length && !this.#truncated; start += 4096) {
            const text = decoder.write(data.subarray(start, start + 4096))
            await publish(guard ? guard.write(text) : text)
          }
        }
        const tail = decoder.end()
        await publish(guard ? guard.write(tail) + guard.end() : tail)
      } catch (error) {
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

  // This pipe owner can split retained pages at previously published cursors.
  // Screen snapshots and remote handles do not share that internal operation.
  read(after = this.#offset, until = Infinity) {
    if (!Number.isSafeInteger(after) || after < this.#offset || after > this.#offset + this.#fragments.length) throw new Refusal('Invalid process output cursor')
    if (this.#finished && this.#failure) throw this.#failure
    const output = { stdout: '', stderr: '' }
    let cursor = after, bytes = 0, ordered = ''
    while (cursor < this.#offset + this.#fragments.length && cursor < until) {
      const fragment = this.#fragments[cursor - this.#offset]!, size = Buffer.byteLength(fragment.text)
      if (bytes + size > 65536) break
      output[fragment.stream] += fragment.text
      if(this.#ordered)ordered+=fragment.text
      bytes += size
      cursor++
    }
    return { ...output, ...(this.#ordered ? {output:ordered} : {}), cursor, more: cursor < this.#offset + this.#fragments.length, state: this.#finished ? 'exited' : 'running',
      exitCode: this.#child.exitCode, signal: this.#child.signalCode, timedOut: this.#timedOut, truncated: this.#truncated, diagnostics: this.#diagnostics }
  }

  // Only an acknowledged consumer may release bytes. Cursors never rewind or
  // silently skip output; finite command sessions retain their existing pages.
  discard(after: number): void {
    this.read(after)
    for (const fragment of this.#fragments.splice(0, after - this.#offset)) this.#bytes -= Buffer.byteLength(fragment.text)
    this.#offset = after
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
      if (Buffer.byteLength(chars) > this.#inputBytes) throw new Refusal(`Process input exceeds ${this.#inputBytes} bytes`)
      if (Buffer.from(chars).toString('utf8') !== chars) throw new Refusal('Process input must be valid UTF-8 text')
      if (this.#ended || this.#closed || this.#stop || this.#child.stdin.destroyed) throw new Refusal('Process stdin is closed. To read output, omit chars and end; use after with the last observed cursor. Do not restart the command to observe it.')
      if (end) this.#ended = true
      await new Promise<void>((resolve, reject) => {
        const abort = () => finish(new Error('Process input aborted; delivery may be partial'))
        const closed = () => finish(new Error('Process closed during input; delivery may be partial'))
        const finish = (error?: Error | null) => {
          signal.removeEventListener('abort', abort)
          this.#child.removeListener('close', closed)
          this.#child.stdin.removeListener('error', finish)
          if (error) reject(error); else resolve()
        }
        signal.addEventListener('abort', abort, { once: true })
        this.#child.once('close', closed)
        this.#child.stdin.once('error', finish)
        if (end) this.#child.stdin.end(chars, () => finish())
        else this.#child.stdin.write(chars, finish)
      })
    })
    this.#writes = result.catch(() => {})
    return result
  }

  stop(): Promise<void> {
    if (this.#stop) return this.#stop
    this.#stop = (async () => {
      try {
      const child = this.#child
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
      } else if (child.pid) {
        const signal = async (name: NodeJS.Signals): Promise<boolean> => {
          try { process.kill(-child.pid!, name); return true }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
            if (process.platform !== 'darwin' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
            // XNU excludes zombies from killpg's eligible members and can
            // report EPERM while our exiting child has not yet been reaped.
            // Join that exact child, then require the group to be absent.
            const lifetime = new AbortController()
            try {
              await Promise.race([this.#closure, this.#clock.wait(1000, lifetime.signal).then(() => {throw error})])
            } finally {lifetime.abort()}
            try {process.kill(-child.pid!, 0)}
            catch (observed) {if ((observed as NodeJS.ErrnoException).code === 'ESRCH') return false}
            throw error
          }
        }
        if (await signal('SIGTERM')) {
          await this.#clock.wait(100)
          await signal('SIGKILL')
        }
      }
      if (!this.#closed) {
        const lifetime = new AbortController()
        try {
          await Promise.race([this.#closure, this.#clock.wait(1000, lifetime.signal).then(() => { throw new Error('Process closure not observed') })])
        } finally { lifetime.abort() }
      }
      } finally {await this.#cleanup?.()}
    })()
    void this.#stop.catch(error => {
      this.#failure = error instanceof Error ? error : new Error('Process cleanup failed')
      this.#cleanupFailure = this.#failure
      this.#child.stdout.destroy()
      this.#child.stderr.destroy()
      this.#child.stdin.destroy()
      this.#child.unref()
      this.#reject(this.#failure)
    })
    return this.#stop
  }

  #wake(): void { for (const wake of this.#observers) wake() }
}
