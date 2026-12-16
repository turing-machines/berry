import {randomUUID} from 'node:crypto'
import {translateTerminalKey} from '../../adapters/terminal/keys.ts'
import {encodeMouse, tracksMouse, type TerminalInputEvent} from './input.ts'
import {TerminalExitError, type TerminalStatus} from './exit.ts'

const alternate = '\x1b[?1049h'
const hideCursor = '\x1b[?25l'

type FileListing = {path: string; entries: readonly {name: string; type: string; bytes?: number}[]; next: number | null}
type DeletedPath = {path: string; kind: 'file' | 'directory'; entries?: number}

export type TerminalHost = Readonly<{
  available: boolean
  openShell(cols: number, rows: number, cwd?: string, signal?: AbortSignal): Promise<{id: string; url: string}>
  terminalUrl(id: string, signal?: AbortSignal): Promise<string | null>
  closeShell(id: string): Promise<void>
  openSession(sessionId: string, cols: number, rows: number, signal?: AbortSignal): Promise<string | null>
  listFiles(path?: string, limit?: number, signal?: AbortSignal, offset?: number): Promise<FileListing>
  readFile(path: string, offset?: number, limit?: number, signal?: AbortSignal): Promise<{path: string; content: string; version: string; bytes: number; total_lines: number; offset: number; next?: number}>
  deleteFile(path: string, signal?: AbortSignal): Promise<DeletedPath>
}>

export type TerminalScreenFrame = Readonly<{
  rows: readonly string[]
  plainRows: readonly string[]
  scrollback: readonly string[]
  alternate: boolean
  mouseTracking: boolean
  cursor: Readonly<{row: number; col: number; visible: boolean}>
  title?: string
  clipboard?: string
  inputBy?: 'agent' | 'person'
  inputAt?: number
  controlHeld: boolean
}>

type RawFrame = TerminalStatus & Readonly<{
  cursor: number
  control?: Readonly<{held: boolean; pending: number}>
  input?: Readonly<{by: 'agent' | 'person'; at: number}>
  screen?: Readonly<{
    cols: number
    rows: number
    x: number
    y: number
    lines: readonly string[]
    ansi: string
    styled?: readonly string[]
    scrollback?: readonly string[]
    alternate?: boolean
    title?: string
    clipboard?: Readonly<{seq: number; data: string}>
  }>
}>

async function postResource(url: string, body: object, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const response = await fetch(url + 'api/resource', {
    method: 'POST', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    let message = 'Terminal resource request failed (HTTP ' + response.status + ')'
    try {
      const data = await response.json() as {error?: {message?: string} | string}
      if (typeof data?.error === 'string') message = data.error
      else if (typeof data?.error?.message === 'string') message = data.error.message
    } catch {}
    throw new Error(message)
  }
  return await response.json() as Record<string, unknown>
}

// Scoped terminal host capability for terminal presentations that host child
// OS shells or attach to sibling session terminals.
export function terminalHost(env: Readonly<Record<string, string | undefined>> = process.env): TerminalHost {
  const url = env.BERRY_TERMINAL_HOST_URL
  return Object.freeze({
    available: Boolean(url),
    async openShell(cols: number, rows: number, cwd?: string, signal?: AbortSignal): Promise<{id: string; url: string}> {
      if (!url) throw new Error('Terminal host capability is unavailable')
      const res = await postResource(url, {operation: 'pty.open', cols, rows, ...(cwd && {cwd})}, signal)
      if (typeof res.id !== 'string' || typeof res.url !== 'string') throw new Error('Invalid terminal shell address')
      return {id: res.id, url: res.url}
    },
    async terminalUrl(id: string, signal?: AbortSignal): Promise<string | null> {
      if (!url) return null
      const res = await postResource(url, {operation: 'pty.url', id}, signal)
      return typeof res.url === 'string' ? res.url : null
    },
    async closeShell(id: string): Promise<void> {
      if (!url) return
      await postResource(url, {operation: 'pty.close', id}).catch(() => {})
    },
    async openSession(sessionId: string, cols: number, rows: number, signal?: AbortSignal): Promise<string | null> {
      if (!url) return null
      const res = await postResource(url, {operation: 'session.open', sessionId, cols, rows}, signal)
      return typeof res.url === 'string' ? res.url : null
    },
    async listFiles(path = '.', limit = 200, signal?: AbortSignal, offset = 0) {
      if (!url) throw new Error('Terminal host capability is unavailable')
      return await postResource(url, {operation: 'files.list', path, limit, offset}, signal) as FileListing
    },
    async readFile(path: string, offset = 0, limit = 1000, signal?: AbortSignal) {
      if (!url) throw new Error('Terminal host capability is unavailable')
      return await postResource(url, {operation: 'files.read', path, offset, limit}, signal) as {path: string; content: string; version: string; bytes: number; total_lines: number; offset: number; next?: number}
    },
    async deleteFile(path: string, signal?: AbortSignal) {
      if (!url) throw new Error('Terminal host capability is unavailable')
      return await postResource(url, {operation: 'files.delete', path}, signal) as DeletedPath
    },
  })
}

// Generic pure-JS client for Berry's api/resource terminal protocol.
// Projects any remote or local PTY screen into self-contained ANSI rows and
// scopes the human input lease strictly to pane focus so an agent can type
// when the human moves focus away while the pane continues live observation.
export class TerminalResource {
  readonly #url: string | Promise<string>
  readonly #stop = new AbortController()
  #resolvedUrl: string | undefined
  #running = false
  #focused = true
  #cols = 80
  #rows = 24
  #screenCols = 0
  #screenRows = 0
  #requestedSize = ''
  #token: string | undefined
  #renewed = 0
  #sequence = 0
  #modes = new Set<string>()
  #clipboardSeq = 0
  #buffered = ''
  #writes = Promise.resolve()
  #lease = Promise.resolve()
  #closed = false
  #loop: Promise<void> | undefined
  #writeError?: Error

  constructor(url: string | Promise<string>) {this.#url = url}

  get closed(): boolean {return this.#closed}

  mode(number: number): boolean {return this.#modes.has('\x1b[?' + number + 'h')}

  setFocused(focused: boolean): void {
    if (this.#closed || this.#focused === focused) return
    this.#focused = focused
    if (!focused) {
      this.#buffered = ''
      this.#lease = this.#lease.then(() => this.#releaseLease()).catch(() => {})
    } else if (this.#running && this.#resolvedUrl) {
      this.#lease = this.#lease.then(() => this.#claimLease(this.#stop.signal)).catch(() => {})
    }
  }

  start(cols: number, rows: number, onFrame: (frame: TerminalScreenFrame) => void, onExit?: (reason: string, error?: Error) => void, signal?: AbortSignal): void {
    this.#cols = cols
    this.#rows = rows
    const attached = signal ? AbortSignal.any([signal, this.#stop.signal]) : this.#stop.signal
    this.#loop = this.#run(onFrame, onExit, attached)
  }

  sendInput(event: TerminalInputEvent, raw: string): void {
    if (this.#closed) return
    let encoded: string | undefined = raw
    if (event.type === 'mouse') {
      encoded = encodeMouse(this, event, Math.max(1, Math.min(this.#rows, event.row)))
    } else if (event.type === 'text') {
      if (raw.startsWith('\x1b[200~')) encoded = this.mode(2004) ? raw : event.text
      else if (event.text.includes('\n') && this.mode(2004)) encoded = '\x1b[200~' + event.text + '\x1b[201~'
    } else if (event.type === 'key' || event.type === 'sequence') {
      encoded = translateTerminalKey(raw, this.mode(1))
    }
    if (!encoded) return
    const had = this.#buffered.length > 0
    this.#buffered += encoded
    if (this.#token) {
      if (!had) queueMicrotask(() => this.#flush())
    } else if (this.#focused && this.#running && this.#resolvedUrl) {
      this.#lease = this.#lease.then(() => this.#claimLease(this.#stop.signal)).catch(() => {})
    }
  }

  resize(cols: number, rows: number): void {
    this.#cols = Math.max(1, Math.floor(cols))
    this.#rows = Math.max(1, Math.floor(rows))
    this.#requestedSize = ''
    if (this.#closed || !this.#running || !this.#resolvedUrl) return
    this.#syncSize()
  }

  #syncSize(): void {
    const key = this.#cols + 'x' + this.#rows
    if (this.#closed || !this.#running || !this.#resolvedUrl) return
    if (this.#screenCols === this.#cols && this.#screenRows === this.#rows) {this.#requestedSize = key; return}
    if (this.#requestedSize === key) return
    this.#requestedSize = key
    const cols = this.#cols, rows = this.#rows, url = this.#resolvedUrl
    this.#queue(async () => {
      if (this.#closed || !this.#running) return
      const token = this.#token
      const payload = token
        ? {operation: 'resize', token, sequence: ++this.#sequence, cols, rows}
        : {operation: 'resize', cols, rows}
      await postResource(url, payload, this.#stop.signal).catch(() => {
        if (this.#requestedSize === key) this.#requestedSize = ''
      })
    })
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#stop.abort()
    await this.#writes.catch(() => {})
    await this.#lease.catch(() => {})
    await this.#releaseLease()
    await this.#loop?.catch(() => {})
  }

  async #claimLease(signal: AbortSignal): Promise<void> {
    if (this.#closed || !this.#focused || !this.#running || this.#token || !this.#resolvedUrl || signal.aborted) return
    const lease = await postResource(this.#resolvedUrl, {operation: 'claim', client: randomUUID()}, signal)
    if (!this.#focused || this.#closed) {
      await postResource(this.#resolvedUrl, {operation: 'release', token: String(lease.token)}).catch(() => {})
      return
    }
    this.#token = String(lease.token)
    this.#sequence = Number(lease.sequence ?? 0)
    this.#renewed = Date.now()
    this.#syncSize()
    if (this.#buffered) this.#flush()
  }

  async #releaseLease(): Promise<void> {
    if (!this.#token || !this.#resolvedUrl) return
    const token = this.#token
    this.#token = undefined
    await this.#writes.catch(() => {})
    await postResource(this.#resolvedUrl, {operation: 'release', token}).catch(() => {})
  }

  #queue(op: () => Promise<unknown>): void {
    this.#writes = this.#writes.then(async () => {if (!this.#stop.signal.aborted) await op()}).catch(error => {
      this.#writeError = error
      this.#stop.abort()
    })
  }

  #flush(): void {
    if (!this.#buffered || this.#closed || !this.#token) {if (this.#closed || !this.#focused) this.#buffered = ''; return}
    const chunk = this.#buffered
    this.#buffered = ''
    const token = this.#token
    this.#queue(async () => {
      if (this.#token !== token) return
      for (const part of chunk.match(/[\s\S]{1,8192}/gu) ?? []) {
        await postResource(await this.#url, {operation: 'write', token, sequence: ++this.#sequence, chars: part}, this.#stop.signal)
      }
    })
  }

  #parseScreen(frame: RawFrame): TerminalScreenFrame {
    const screen = frame.screen!
    const rawModes = screen.ansi.match(/(?:\x1b\[\??\d+[hl])+$/)?.[0] ?? ''
    const cells = screen.ansi.slice(0, screen.ansi.length - rawModes.length)
    const tokens: string[] = rawModes.match(/\x1b\[\??\d+[hl]/g) ?? []
    const cursorHidden = tokens.includes(hideCursor)
    this.#modes = new Set(tokens.filter(t => t !== hideCursor))
    const split = cells.indexOf(alternate)
    const alt = split < 0 ? '' : cells.slice(split + alternate.length)
    const rows = screen.styled ?? (alt.startsWith('\x1b[H')
      ? alt.slice(3).replace(/\x1b\[\d+;\d+H$/, '').split('\r\n')
      : screen.lines)
    let clipboard: string | undefined
    if (screen.clipboard && screen.clipboard.seq > this.#clipboardSeq) {
      this.#clipboardSeq = screen.clipboard.seq
      clipboard = Buffer.from(screen.clipboard.data, 'base64').toString('utf8')
    }
    return {
      rows,
      plainRows: screen.lines,
      scrollback: screen.scrollback ?? [],
      alternate: Boolean(screen.alternate || split >= 0),
      mouseTracking: tracksMouse(this),
      cursor: {row: screen.y + 1, col: screen.x + 1, visible: !cursorHidden},
      controlHeld: Boolean(frame.control?.held),
      ...(screen.title && {title: screen.title}),
      ...(frame.input && {inputBy: frame.input.by, inputAt: frame.input.at}),
      ...(clipboard !== undefined && {clipboard}),
    }
  }

  async #run(onFrame: (frame: TerminalScreenFrame) => void, onExit: ((reason: string, error?: Error) => void) | undefined, attached: AbortSignal): Promise<void> {
    let revision = -1
    let controlKey = ''
    let reason = 'closed'
    let failure: Error | undefined
    try {
      const url = await this.#url
      this.#resolvedUrl = url
      while (!attached.aborted) {
        const res = await fetch(url + 'api/resource' + (revision < 0 ? '' : '?after=' + revision), {
          signal: AbortSignal.any([attached, AbortSignal.timeout(10000)]), redirect: 'error',
        })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        const frame = await res.json() as RawFrame
        if (!frame.screen) throw new Error('Process has no terminal')
        this.#running = frame.state === 'running'
        this.#screenCols = frame.screen.cols
        this.#screenRows = frame.screen.rows
        if (this.#running && this.#focused && !this.#token) {
          this.#lease = this.#lease.then(() => this.#claimLease(attached))
          await this.#lease
        } else if (this.#running && this.#focused && this.#token && Date.now() - this.#renewed >= 3000) {
          const token = this.#token
          await postResource(url, {operation: 'renew', token}, attached).then(() => {this.#renewed = Date.now()}, () => {
            if (this.#token === token) this.#token = undefined
          })
        }
        if (this.#running) this.#syncSize()
        const nextControlKey = `${frame.control?.held ? 1 : 0}:${frame.input?.by ?? ''}:${frame.input?.at ?? 0}`
        if (frame.cursor !== revision || nextControlKey !== controlKey) {
          revision = frame.cursor
          controlKey = nextControlKey
          onFrame(this.#parseScreen(frame))
        }
        if (frame.state !== 'running') {
          TerminalExitError.check(frame)
          reason = 'exit 0'
          break
        }
      }
    } catch (error) {
      if (!attached.aborted) failure = error instanceof Error ? error : new Error(String(error))
    } finally {
      this.#running = false
      if (!this.#closed) {
        this.#closed = true
        await this.#lease.catch(() => {})
        await this.#releaseLease()
        failure ??= this.#writeError
        onExit?.(failure?.message ?? reason, failure)
      }
    }
  }
}
