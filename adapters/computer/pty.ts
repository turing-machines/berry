import native, {type IPty} from 'node-pty'
import headless from '@xterm/headless'
import serialization from '@xterm/addon-serialize'
import type {Clock} from '../../runtime/time/clock.ts'
import {Refusal} from '../refusal.ts'
import {terminalSize} from '../terminal/size.ts'
import {isTerminalBackground} from '../terminal/background.ts'
import {terminate, terminationConfirmation} from '../process/termination.ts'
import {processGroupRunning} from '../process/process-identity.ts'
import {valuePageBytes} from '../../runtime/memory/value.ts'
import type {Launch, ProcessHandle, ProcessObservation} from '../process/contract.ts'

type Terminal = InstanceType<typeof headless.Terminal>
type Cell = NonNullable<ReturnType<NonNullable<ReturnType<Terminal['buffer']['active']['getLine']>>['getCell']>>

function cellSgr(cell: Cell): string {
  if (cell.isAttributeDefault()) return ''
  const codes: number[] = []
  if (cell.isFgRGB()) {
    const c = cell.getFgColor()
    codes.push(38, 2, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff)
  } else if (cell.isFgPalette()) {
    const c = cell.getFgColor()
    if (c >= 16) codes.push(38, 5, c)
    else codes.push(c & 8 ? 90 + (c & 7) : 30 + (c & 7))
  }
  if (cell.isBgRGB()) {
    const c = cell.getBgColor()
    codes.push(48, 2, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff)
  } else if (cell.isBgPalette()) {
    const c = cell.getBgColor()
    if (c >= 16) codes.push(48, 5, c)
    else codes.push(c & 8 ? 100 + (c & 7) : 40 + (c & 7))
  }
  if (cell.isBold()) codes.push(1)
  if (cell.isDim()) codes.push(2)
  if (cell.isItalic()) codes.push(3)
  if (cell.isUnderline()) codes.push(4)
  if (cell.isBlink()) codes.push(5)
  if (cell.isInverse()) codes.push(7)
  if (cell.isInvisible()) codes.push(8)
  if (cell.isStrikethrough()) codes.push(9)
  if (cell.isOverline()) codes.push(53)
  return codes.join(';')
}

// Serialize a range of VT buffer rows as self-contained ANSI lines so remote
// displays can render both primary/scrollback and alternate screens without SGR bleed.
function serializeBufferRows(screen: Terminal, buffer: Terminal['buffer']['active'], startY: number, count: number): string[] {
  const cell = buffer.getNullCell()
  const rows: string[] = []
  for (let i = 0; i < count; i++) {
    const line = buffer.getLine(startY + i)
    if (!line) {rows.push(''); continue}
    let last = -1
    for (let x = screen.cols - 1; x >= 0; x--) {
      line.getCell(x, cell)
      if (cell.getChars() !== '' || !cell.isAttributeDefault()) {last = x; break}
    }
    let out = ''
    let prev = ''
    for (let x = 0; x <= last; x++) {
      line.getCell(x, cell)
      if (cell.getWidth() === 0) continue
      const style = cellSgr(cell)
      if (style !== prev) {
        out += style ? '\x1b[0;' + style + 'm' : '\x1b[0m'
        prev = style
      }
      out += cell.getChars() || ' '
    }
    if (prev) out += '\x1b[0m'
    rows.push(out)
  }
  return rows
}

function serializeAlternateRows(screen: Terminal): string {
  const buffer = screen.buffer.alternate
  const rows = serializeBufferRows(screen, buffer, 0, screen.rows)
  return `\x1b[?1049h\x1b[H${rows.join('\r\n')}\x1b[${buffer.cursorY + 1};${buffer.cursorX + 1}H`
}

function serializeModes(screen: Terminal, sgrMouse: boolean, cursorHidden: boolean, bracketedPaste: boolean): string {
  const modes = screen.modes
  let out = ''
  if (modes.applicationCursorKeysMode) out += '\x1b[?1h'
  if (modes.applicationKeypadMode) out += '\x1b[?66h'
  if (modes.bracketedPasteMode || bracketedPaste) out += '\x1b[?2004h'
  if (modes.insertMode) out += '\x1b[4h'
  if (modes.originMode) out += '\x1b[?6h'
  if (modes.reverseWraparoundMode) out += '\x1b[?45h'
  if (modes.sendFocusMode) out += '\x1b[?1004h'
  if (modes.wraparoundMode === false) out += '\x1b[?7l'
  if (modes.mouseTrackingMode === 'x10') out += '\x1b[?9h'
  else if (modes.mouseTrackingMode === 'vt200') out += '\x1b[?1000h'
  else if (modes.mouseTrackingMode === 'drag') out += '\x1b[?1002h'
  else if (modes.mouseTrackingMode === 'any') out += '\x1b[?1003h'
  if (sgrMouse && modes.mouseTrackingMode !== 'none') out += '\x1b[?1006h'
  if (cursorHidden) out += '\x1b[?25l'
  return out
}

function sanitizeTitle(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 128)
}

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
  #cursorHidden = false
  #sgrMouse = false
  #bracketedPaste = false
  #title: string | undefined
  #background: string | undefined
  #clipboardSeq = 0
  #clipboard: {seq: number; data: string} | undefined
  #syncTimer: NodeJS.Timeout | undefined
  #cleanupFailure: Error | undefined
  #failure: Error | undefined

  constructor(launch: Launch, environment: Readonly<Record<string, string>>, clock: Clock,
    filter?: () => {write(text: string): string; end(): string}, cleanup?: () => Promise<void>) {
    const {cols, rows} = launch.terminal!
    Pty.dimensions(cols, rows)
    this.#clock = clock; this.#cleanup = cleanup; this.#inputBytes = launch.inputBytes ?? valuePageBytes
    // ConPTY reflows the active line on resize and sends subsequent edits at its new coordinates.
    this.#screen = new headless.Terminal({cols, rows, reflowCursorLine: process.platform === 'win32',
      scrollback: 2000, allowProposedApi: true, logLevel: 'off'})
    this.#screen.loadAddon(this.#serialize)
    // Track standard DEC private modes omitted by SerializeAddon so remote
    // viewers preserve cursor visibility, SGR mouse, and bracketed paste verbatim.
    this.#screen.parser.registerCsiHandler({prefix: '?', final: 'h'}, params => {
      for (const p of params) {
        if (p === 25) this.#cursorHidden = false
        if (p === 1006) this.#sgrMouse = true
        if (p === 2004) this.#bracketedPaste = true
      }
      return false
    })
    this.#screen.parser.registerCsiHandler({prefix: '?', final: 'l'}, params => {
      for (const p of params) {
        if (p === 25) this.#cursorHidden = true
        if (p === 1006) this.#sgrMouse = false
        if (p === 2004) this.#bracketedPaste = false
      }
      return false
    })
    // Capture dynamic window title from OSC 0 / OSC 2 (bash, vim, mc, htop).
    const setTitle = (data: string) => {
      const next = sanitizeTitle(data)
      this.#title = next || undefined
      return false
    }
    this.#screen.parser.registerOscHandler(0, setTitle)
    this.#screen.parser.registerOscHandler(2, setTitle)
    // Capture only color assignments. A viewer reopening the screen needs
    // its current background, never a replay of a terminal color query.
    this.#screen.parser.registerOscHandler(11, data => {
      if (isTerminalBackground(data)) this.#background = data.toLowerCase()
      return false
    })
    this.#screen.parser.registerOscHandler(111, data => {
      if (!data) this.#background = undefined
      return false
    })
    // Forward bounded write-only OSC 52 clipboard payloads to remote viewers.
    // Never admit OSC 52 clipboard queries ('?').
    this.#screen.parser.registerOscHandler(52, data => {
      const match = /^[cp]*;([A-Za-z0-9+/=]{1,350000})$/.exec(data)
      if (match) this.#clipboard = {seq: ++this.#clipboardSeq, data: match[1]!}
      return true
    })
    // The packaged ConPTY closes the pseudoconsole directly, without starting a
    // console-list process on the desktop when a background terminal stops.
    try {this.#pty = native.spawn(launch.command, [...launch.args ?? []], {cwd: launch.cwd, env: {...environment, TERM: 'xterm-256color'}, cols, rows, name: 'xterm-256color', useConptyDll: true})}
    catch (error) {this.#screen.dispose(); throw new Refusal(error instanceof Error ? error.message : 'PTY creation failed')}
    const guard = filter?.()
    const publish = () => {
      if (this.#syncTimer) {clearTimeout(this.#syncTimer); this.#syncTimer = undefined}
      this.#revision++
      this.#wake()
    }
    const accept = (text: string) => {
      if (!text || this.#truncated) return
      const size = Buffer.byteLength(text)
      this.#pendingBytes += size
      if (this.#pendingBytes > launch.bytes) {this.#truncated = true; void this.stop().catch(() => {}); return}
      this.#tail = this.#tail.then(() => new Promise<void>(resolve => this.#screen.write(text, resolve)))
        .then(() => {
          this.#pendingBytes -= size
          if (this.#pendingBytes > 0) return
          if (this.#screen.modes.synchronizedOutputMode) {
            // Defer mid-frame snapshots while DEC 2026 synchronized output is open.
            if (!this.#syncTimer) {
              this.#syncTimer = setTimeout(() => {this.#syncTimer = undefined; if (!this.#finished) publish()}, 100)
              this.#syncTimer.unref?.()
            }
            return
          }
          publish()
        })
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
      finally {
        if (this.#syncTimer) {clearTimeout(this.#syncTimer); this.#syncTimer = undefined}
        this.#finished = true; this.#timer.abort(); this.#revision++; this.#wake()
      }
    })
    void this.done.catch(error => {this.#failure = error})
    if (launch.timeout !== null) void clock.wait(launch.timeout, this.#timer.signal).then(() => {
      this.#timedOut = true; return this.stop()
    }).catch(error => {if (!this.#timer.signal.aborted) this.#failure = error})
  }
  static dimensions(cols: number, rows: number) {
    const size = terminalSize(cols, rows)
    if (size.cols !== cols || size.rows !== rows) throw new Refusal('Terminal dimensions exceed the supported grid')
  }
  get finished() {return this.#finished}
  get cleanupFailure() {return this.#cleanupFailure}
  get cursor() {return this.#revision}
  get pid(): number {return this.#pty.pid}
  get status() {
    return {state: this.#cleanupFailure ? 'unknown' : this.#finished ? 'exited' : 'running',
      exitCode: this.#exitCode, signal: this.#signal, timedOut: this.#timedOut, truncated: this.#truncated,
      ...(this.#failure ? {reason: this.#failure.message} : {})}
  }
  async read(after = 0): Promise<ProcessObservation> {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.#revision) throw new Refusal('Invalid terminal screen revision')
    await this.#tail
    const buffer = this.#screen.buffer.active, lines: string[] = []
    for (let row = 0; row < this.#screen.rows; row++) lines.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '')
    const isAlt = buffer.type === 'alternate'
    const styled = serializeBufferRows(this.#screen, buffer, buffer.baseY, this.#screen.rows)
    const scrollCount = !isAlt && buffer.baseY > 0 ? Math.min(500, buffer.baseY) : 0
    const scrollback = scrollCount ? serializeBufferRows(this.#screen, buffer, buffer.baseY - scrollCount, scrollCount) : undefined
    const primary = this.#serialize.serialize({scrollback: 64, excludeAltBuffer: true, excludeModes: true})
    const alternate = isAlt ? serializeAlternateRows(this.#screen) : ''
    const modes = serializeModes(this.#screen, this.#sgrMouse, this.#cursorHidden, this.#bracketedPaste)
    return {stdout: '', stderr: '', cursor: this.#revision, more: false, ...this.status,
      screen: {cols: this.#screen.cols, rows: this.#screen.rows, x: buffer.cursorX, y: buffer.cursorY, lines, ansi: primary + alternate + modes,
        styled, alternate: isAlt,
        ...(scrollback && {scrollback}),
        ...(this.#title && {title: this.#title}),
        ...(this.#background && {background: this.#background}),
        ...(this.#clipboard && {clipboard: this.#clipboard})}}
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
    if (Buffer.byteLength(chars) > this.#inputBytes || !chars.isWellFormed()) throw new Refusal('Terminal input must be bounded UTF-8 text')
    if (this.#finished || this.#closing) throw new Refusal('Terminal process has ended')
    this.#pty.write(chars)
  }
  resize(cols: number, rows: number) {
    Pty.dimensions(cols, rows)
    if (this.#finished || this.#closing) throw new Refusal('Terminal process has ended')
    // A child can change its native grid independently (e.g. with stty).
    // Reapply the requested size, then publish only a changed screen.
    this.#pty.resize(cols, rows)
    if (this.#screen.cols === cols && this.#screen.rows === rows) return
    this.#screen.resize(cols, rows)
    this.#revision++
    this.#wake()
  }
  stop(): Promise<void> {
    return this.#stop ??= (async () => {
      this.#closing = true
      if (!this.#finished) {
        await this.#terminate()
        const timer = new AbortController()
        try {await Promise.race([this.done, this.#clock.wait(terminationConfirmation, timer.signal).then(() => {throw new Error('PTY termination is unconfirmed')})])}
        finally {timer.abort()}
      }
    })()
  }
  #terminate(): Promise<void> {
    return this.#termination ??= (async () => {
      if (process.platform === 'win32') {this.#pty.kill(); return}
      const signal = (name: NodeJS.Signals | 0) => {
        if (name === 0) return processGroupRunning(this.#pty.pid)
        // Interactive POSIX shells ignore SIGTERM; send SIGHUP too so closing a
        // PTY terminates idle shells immediately instead of waiting for SIGKILL.
        if (name === 'SIGTERM') {try {process.kill(-this.#pty.pid, 'SIGHUP')} catch {}}
        try {process.kill(-this.#pty.pid, name); return true}
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ESRCH') return false
          // XNU reports EPERM for a zombie-only group; terminate() confirms via processGroupRunning.
          if (code === 'EPERM' && process.platform === 'darwin') return true
          throw error
        }
      }
      await terminate(signal, this.#exit, this.#clock)
    })()
  }
  #wake() {for (const wake of this.#changed) wake()}
}
