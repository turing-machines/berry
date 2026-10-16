import {createRequire} from 'node:module'
import type {IPty} from 'node-pty'
import headless from '@xterm/headless'
import serialization from '@xterm/addon-serialize'
import type {Clock} from '../../machine/control/clock.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import type {Launch, ProcessHandle, ProcessObservation} from '../../machine/computer.ts'

// The native addon loads when a terminal is first launched: a host that runs
// only pipe sessions needs no built addon, and a missing one refuses that launch.
const native = () => createRequire(import.meta.url)('node-pty') as typeof import('node-pty')

// The host VT is authoritative. Every reader receives a projection of that
// same screen; reconnecting a view never launches or replays a command.
export class Pty implements ProcessHandle {
  readonly ready = Promise.resolve()
  readonly done: Promise<void>
  readonly #pty: IPty
  readonly #screen: InstanceType<typeof headless.Terminal>
  readonly #serialize = new serialization.SerializeAddon()
  readonly #clock: Clock
  readonly #inputBytes: number
  readonly #cleanup: (() => Promise<void>) | undefined
  readonly #changed = new Set<() => void>()
  readonly #timer = new AbortController()
  readonly #exit: Promise<void>
  #tail: Promise<void> = Promise.resolve()
  #stop: Promise<void> | undefined
  #termination: Promise<void> | undefined
  #finished = false
  #closing = false
  #revision = 0
  #exitCode: number | null = null
  #signal: number | null = null
  #timedOut = false
  #truncated = false
  #pendingBytes = 0
  #cleanupFailure: Error | undefined
  #failure: Error | undefined

  constructor(launch: Launch, environment: Readonly<Record<string, string>>, clock: Clock,
    filter?: () => {write(text: string): string; end(): string}, cleanup?: () => Promise<void>) {
    const {cols, rows} = launch.terminal!
    Pty.dimensions(cols, rows)
    this.#clock = clock; this.#cleanup = cleanup; this.#inputBytes = launch.inputBytes ?? 65536
    this.#screen = new headless.Terminal({cols, rows, scrollback: 256, allowProposedApi: true, logLevel: 'off'})
    this.#screen.loadAddon(this.#serialize)
    try {this.#pty = native().spawn(launch.command, [...launch.args ?? []], {cwd: launch.cwd, env: {...environment, TERM: 'xterm-256color'}, cols, rows, name: 'xterm-256color'})}
    catch (error) {this.#screen.dispose(); throw new Refusal(error instanceof Error ? error.message : 'PTY creation failed')}
    const guard = filter?.()
    const accept = (text: string) => {
      if (!text || this.#truncated) return
      const size = Buffer.byteLength(text)
      this.#pendingBytes += size
      if (this.#pendingBytes > launch.bytes) {this.#truncated = true; void this.stop().catch(() => {}); return}
      this.#tail = this.#tail.then(() => new Promise<void>(resolve => this.#screen.write(text, resolve)))
        .then(() => {this.#pendingBytes -= size; this.#revision++; this.#wake()})
    }
    this.#pty.onData(text => accept(guard ? guard.write(text) : text))
    this.#exit = new Promise(resolve => this.#pty.onExit(event => {
      this.#exitCode = event.exitCode; this.#signal = event.signal ?? null
      if (guard) accept(guard.end())
      resolve()
    }))
    // Only the authoritative VT answers device queries, through the same PTY.
    this.#screen.onData(text => {if (!this.#closing) this.#pty.write(text)})
    this.done = this.#exit.then(async () => {
      try {await this.#terminate(); await this.#tail; await this.#cleanup?.()}
      catch (error) {this.#cleanupFailure = error instanceof Error ? error : new Error('PTY cleanup failed'); throw this.#cleanupFailure}
      finally {this.#finished = true; this.#timer.abort(); this.#revision++; this.#wake()}
    })
    void this.done.catch(error => {this.#failure = error})
    if (launch.timeout !== null) void clock.wait(launch.timeout, this.#timer.signal).then(() => {
      this.#timedOut = true; return this.stop()
    }).catch(error => {if (!this.#timer.signal.aborted) this.#failure = error})
  }
  static dimensions(cols: number, rows: number) {
    if (!Number.isSafeInteger(cols) || cols < 20 || cols > 240 || !Number.isSafeInteger(rows) || rows < 5 || rows > 80)
      throw new Refusal('Terminal dimensions require 20..240 columns and 5..80 rows')
  }
  get finished() {return this.#finished}
  get cleanupFailure() {return this.#cleanupFailure}
  get cursor() {return this.#revision}
  get pid(): number {return this.#pty.pid}
  async read(after = 0): Promise<ProcessObservation> {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.#revision) throw new Refusal('Invalid terminal screen revision')
    await this.#tail
    const buffer = this.#screen.buffer.active, lines: string[] = []
    for (let row = 0; row < this.#screen.rows; row++) lines.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '')
    return {stdout: '', stderr: '', cursor: this.#revision, more: false, state: this.#finished ? 'exited' : 'running',
      exitCode: this.#exitCode, signal: this.#signal, timedOut: this.#timedOut, truncated: this.#truncated,
      screen: {cols: this.#screen.cols, rows: this.#screen.rows, x: buffer.cursorX, y: buffer.cursorY, lines, ansi: this.#serialize.serialize({scrollback: 64})},
      ...(this.#failure ? {reason: this.#failure.message} : {})}
  }
  async observe(after: number, milliseconds: number, signal: AbortSignal) {
    signal.throwIfAborted()
    if (after === this.#revision && !this.#finished && milliseconds) {
      const lifetime = new AbortController()
      let wake!: () => void
      const changed = new Promise<void>(resolve => {wake = resolve})
      this.#changed.add(wake)
      try {await Promise.race([changed, this.#clock.wait(milliseconds, AbortSignal.any([signal, lifetime.signal]))])}
      finally {this.#changed.delete(wake); lifetime.abort()}
    }
    signal.throwIfAborted()
    return this.read(after)
  }
  discard(_after: number) {} // Screens supersede earlier screens; there is no consumable pipe backlog.
  async write(chars: string, end: boolean, signal: AbortSignal) {
    signal.throwIfAborted()
    if (end) throw new Refusal('A terminal has no pipe EOF. Send the application-specific key explicitly, or stop the service.')
    if (Buffer.byteLength(chars) > this.#inputBytes || Buffer.from(chars).toString('utf8') !== chars) throw new Refusal('Terminal input must be bounded UTF-8 text')
    if (this.#finished || this.#closing) throw new Refusal('Terminal process has ended')
    this.#pty.write(chars)
  }
  resize(cols: number, rows: number) {
    Pty.dimensions(cols, rows)
    if (this.#finished || this.#closing) throw new Refusal('Terminal process has ended')
    this.#pty.resize(cols, rows); this.#screen.resize(cols, rows); this.#revision++; this.#wake()
  }
  stop(): Promise<void> {
    return this.#stop ??= (async () => {
      this.#closing = true
      if (!this.#finished) {
        await this.#terminate()
        const timer = new AbortController()
        try {await Promise.race([this.done, this.#clock.wait(3000, timer.signal).then(() => {throw new Error('PTY termination is unconfirmed')})])}
        finally {timer.abort()}
      }
    })()
  }
  #terminate(): Promise<void> {
    return this.#termination ??= (async () => {
      if (process.platform === 'win32') {this.#pty.kill(); return}
      const signal = (name: NodeJS.Signals) => {
        try {process.kill(-this.#pty.pid, name)} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error}
      }
      signal('SIGTERM')
      await this.#clock.wait(100)
      signal('SIGKILL')
    })()
  }
  #wake() {for (const wake of this.#changed) wake()}
}
