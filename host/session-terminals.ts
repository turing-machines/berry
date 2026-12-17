import {createHash, randomUUID} from 'node:crypto'
import {delimiter, dirname, extname, join, resolve} from 'node:path'
import {aborted} from 'node:util'
import {SystemClock} from '../adapters/clock/system.ts'
import {pdfLimits, pdfPreviewLines} from '../adapters/pdf/operation.ts'
import type {SessionWorkspace, Workspace} from '../adapters/workspace/workspace.ts'
import {fileFormat} from '../utils/file-format.ts'
import type {Computer} from '../adapters/computer/computer.ts'
import {Refusal} from '../adapters/refusal.ts'
import {accountVariables, systemEnvironment, utf8Locale} from '../adapters/secrets/environment.ts'
import {terminalControl} from '../adapters/terminal/control.ts'
import {terminalSize} from '../adapters/terminal/size.ts'
import {HTTPError} from '../server/request.ts'
import {Listener, type RequestHandler} from '../server/listener.ts'
import {View} from '../server/view.ts'
import {terminalLaunch} from './package-manifest.ts'
import {packageLimits} from './package-limits.ts'
import {logError, type Logger} from '../utils/log.ts'
import {isObject} from '../utils/object.ts'
import {interrupted} from '../utils/promise.ts'

const finalFrameLifetime = 30000

function terminalEnvironment(extra: readonly string[] = []) {
  // The shared PTY renders into an RGB virtual terminal. The process that
  // started the runtime may have no terminal and can outlive many viewers.
  const env = systemEnvironment(process.env, ['SHELL', ...extra])
  env.COLORTERM = 'truecolor'
  return env
}

type Terminal = {url: string; running(): boolean; close(): Promise<void>}
type Session = {url: string; id: string; local: boolean; remoteScope?: string; authorize(signal: AbortSignal): Promise<unknown>; ended?(signal: AbortSignal): Promise<void>; reopen?(signal: AbortSignal): Promise<Launch | null>}
export type Launch = {uiDir: string; command?: readonly string[]; token: string; cols: number; rows: number}
export type SiblingTerminal = Session & {launch: Launch}
export type SessionPty = Readonly<{
  id: string
  owner: string | Workspace
  viewUrl(): Promise<string>
  cwd: string
  command: string
  control: ReturnType<typeof terminalControl>
  close(): Promise<void>
}>
export type TerminalObservation = Readonly<{
  terminal_id: string
  cwd: string
  command: string
  state: string
  exitCode?: number | null
  signal?: string | number | null
  cols: number
  rows: number
  lines: readonly string[]
  x: number
  y: number
  cursor: number
  alternate: boolean
  title?: string
  held: boolean
  input?: Readonly<{by: 'agent' | 'person'; at: number}>
}>
export type TerminalHostBridge = Readonly<{
  apiHandler?: RequestHandler
  canAccess(callerSessionId: string, operation: string, signal: AbortSignal): Promise<boolean>
  canAttach(callerSessionId: string, targetSessionId: string, signal: AbortSignal): Promise<boolean>
  openSession(targetSessionId: string, cols: number, rows: number, runtimeUrl: string, signal: AbortSignal): Promise<SiblingTerminal | null>
}>

function projectScreen(pty: SessionPty, obs: Awaited<ReturnType<ReturnType<typeof terminalControl>['read']>>): TerminalObservation {
  const screen = obs.screen
  return {
    terminal_id: pty.id,
    cwd: pty.cwd,
    command: pty.command,
    state: obs.state,
    ...(obs.exitCode !== undefined && {exitCode: obs.exitCode}),
    ...(obs.signal !== undefined && {signal: obs.signal}),
    cols: screen?.cols ?? 0,
    rows: screen?.rows ?? 0,
    lines: screen?.lines ?? [],
    x: screen?.x ?? 0,
    y: screen?.y ?? 0,
    cursor: obs.cursor,
    alternate: Boolean(screen?.alternate),
    ...(screen?.title && {title: screen.title}),
    held: obs.control.held,
    ...(obs.input && {input: obs.input}),
  }
}

// This operator host owns native presentations, including those displaying a
// remote agent. Only an explicit package launch may execute native code here.
export class SessionTerminals {
  // A null slot remembers an exited interface without retaining its PTY.
  // These are the first entries reclaimed when a new session needs space.
  readonly #slots = new Map<string, Promise<Terminal> | Terminal | null>()
  #workspaces = 0
  readonly #ptys = new Map<string, SessionPty>()
  readonly #lifetime = new AbortController()
  readonly #computer: Computer
  readonly #capacity: number
  readonly #log: Logger | undefined
  readonly #workspaceFor: SessionWorkspace
  readonly #stateDirectory: string
  #bridge: TerminalHostBridge | undefined
  #apiListener: Listener | undefined
  #apiUrl: Promise<string> | undefined
  constructor(computer: Computer, stateDirectory: string, capacity: number, workspaceFor: SessionWorkspace, log?: Logger) {
    this.#stateDirectory = stateDirectory
    this.#computer = computer
    this.#capacity = capacity
    this.#log = log
    this.#workspaceFor = workspaceFor
  }

  workspaceDirectory(key: string, root: string | undefined, scope = 'local') {
    return join(this.#stateDirectory, createHash('sha256').update(JSON.stringify([root, scope, key])).digest('hex'))
  }

  bindHost(bridge: TerminalHostBridge) {
    this.#bridge = bridge
  }

  get active() {
    if (this.#workspaces || this.#ptys.size > 0) return true
    for (const slot of this.#slots.values()) if (slot instanceof Promise || slot?.running()) return true
    return false
  }

  #ownedPty(sessionId: string, id: string): SessionPty {
    const pty = this.#ptys.get(id)
    if (!pty || pty.owner !== sessionId) throw new Refusal('Unknown terminal: ' + id)
    return pty
  }

  async openPty(owner: string | Workspace, options: Readonly<{cols?: number; rows?: number; cwd?: string; command?: string; args?: readonly string[]; settle?: boolean}>, signal: AbortSignal) {
    const stop = AbortSignal.any([signal, this.#lifetime.signal])
    stop.throwIfAborted()
    if (this.#ptys.size >= this.#capacity) throw new Refusal('Interactive terminal capacity reached')
    const workspace = typeof owner === 'string' ? await this.#workspaceFor(owner, stop) : owner
    if (!workspace) throw new Refusal('No terminal workspace')
    const cwd = await workspace.directory(options.cwd || '.')
    const command = options.command || process.env.SHELL || (process.platform === 'win32' ? process.env.COMSPEC || 'cmd.exe' : '/bin/sh')
    const args = options.args ? [...options.args] : []
    const ptyEnv = terminalEnvironment(accountVariables)
    const subOwned = new AsyncDisposableStack()
    let closing: Promise<void> | undefined
    const close = () => closing ??= subOwned.disposeAsync()
    try {
      const sub = await this.#computer.start({command, args, cwd,
        terminal: terminalSize(options.cols ?? 80, options.rows ?? 24), bytes: packageLimits.maxArchiveBytes, timeout: null},
        Object.entries(ptyEnv).map(([name, value]) => ({name, value})), undefined, stop)
      let viewer: {view: View; url: Promise<string>} | undefined
      let control: ReturnType<typeof terminalControl> | undefined
      // LIFO disposal: stop PTY first so long-polling viewers observe clean exit
      // before control and the HTTP view listener close.
      subOwned.defer(async () => {await viewer?.view.close()})
      subOwned.defer(async () => {if (control) await control.close()})
      subOwned.defer(() => sub.stop())
      await interrupted(sub.ready, stop)
      control = terminalControl(sub, new SystemClock())
      const id = randomUUID()
      let expiry: NodeJS.Timeout | undefined
      subOwned.defer(() => {
        clearTimeout(expiry)
        this.#ptys.delete(id)
      })
      // Agent operations use the PTY directly. Only an attached viewer needs a listener.
      const pty: SessionPty = {id, owner, cwd, command, control, close, viewUrl: async () => {
        if (subOwned.disposed) throw new Refusal('Unknown terminal: ' + id)
        if (!viewer) {
          const view = new View({files: [], resource: pty.control}, this.#log)
          viewer = {view, url: view.listen().catch(async error => {
            await view.close()
            viewer = undefined
            throw error
          })}
        }
        return viewer.url
      }}
      this.#ptys.set(id, pty)
      const ended = () => {
        if (this.#ptys.has(id)) expiry = setTimeout(() => {void close().catch(() => {})}, finalFrameLifetime).unref()
      }
      void sub.done.then(ended, ended)
      let obs = await control.read()
      if (options.settle && obs.state === 'running') {
        const deadline = Date.now() + 600
        while (obs.state === 'running' && Date.now() < deadline) {
          const wait = Math.min(obs.cursor === 0 ? 500 : 120, Math.max(1, deadline - Date.now()))
          const prev = obs.cursor
          try {obs = await control.observe(prev, AbortSignal.any([stop, AbortSignal.timeout(wait)]))}
          catch (error) {if (stop.aborted) throw error; obs = await control.read(); break}
          if (obs.cursor === prev) break
        }
      }
      stop.throwIfAborted()
      return {pty, observation: projectScreen(pty, obs)}
    } catch (error) {await close(); throw error}
  }

  async listPtys(sessionId: string) {
    const items = []
    for (const pty of this.#ptys.values()) {
      if (pty.owner !== sessionId) continue
      const obs = await pty.control.read()
      items.push({
        terminal_id: pty.id,
        cwd: pty.cwd,
        command: pty.command,
        state: obs.state,
        cols: obs.screen?.cols ?? 0,
        rows: obs.screen?.rows ?? 0,
        held: obs.control.held,
        ...(obs.input && {input: obs.input}),
      })
    }
    return {items}
  }

  async readPty(sessionId: string, id: string, after: number | undefined, waitMs: number, signal: AbortSignal): Promise<TerminalObservation> {
    const pty = this.#ownedPty(sessionId, id)
    const stop = AbortSignal.any([signal, this.#lifetime.signal])
    let obs = await pty.control.read()
    if (waitMs <= 0 || obs.state !== 'running') return projectScreen(pty, obs)
    const baseline = after ?? obs.cursor
    const deadline = Date.now() + Math.min(waitMs, 10000)
    while (obs.cursor === baseline && obs.state === 'running' && Date.now() < deadline) {
      const remaining = Math.max(1, deadline - Date.now())
      try {obs = await pty.control.observe(baseline, AbortSignal.any([stop, AbortSignal.timeout(remaining)]))}
      catch (error) {
        if (stop.aborted) throw error
        obs = await pty.control.read()
        break
      }
    }
    return projectScreen(pty, obs)
  }

  async typePty(sessionId: string, id: string, input: Readonly<{chars?: string; keys?: readonly string[]}>, signal: AbortSignal): Promise<TerminalObservation> {
    const pty = this.#ownedPty(sessionId, id)
    const stop = AbortSignal.any([signal, this.#lifetime.signal])
    await pty.control.type(input, stop)
    return projectScreen(pty, await pty.control.read())
  }

  async closePty(owner: string | Workspace, id: string): Promise<boolean> {
    const target = this.#ptys.get(id)
    if (!target || target.owner !== owner) return false
    await target.close()
    return true
  }

  closePtys(owner: string | Workspace) {
    if (!this.#ptys.size) return
    const closing = []
    for (const pty of this.#ptys.values()) if (pty.owner === owner) closing.push(pty.close())
    if (closing.length) return this.#confirmRelease(closing)
  }

  async open(session: Session, signal: AbortSignal, launch?: Launch) {
    const key = JSON.stringify([session.url, session.id])
    let slot = this.#slots.get(key)
    if (!launch) await session.authorize(signal)
    this.#lifetime.signal.throwIfAborted()
    if (slot instanceof Promise) {
      const terminal = await interrupted(slot, signal)
      if (launch || terminal.running()) return terminal.url
      slot = this.#slots.get(key)
    } else if (slot?.running()) return slot.url
    if (!launch) {
      launch = await session.reopen?.(signal) ?? undefined
      if (!launch) {
        if (slot !== undefined) throw new HTTPError(410, 'This terminal interface has exited and cannot be reopened without its package.')
        return null
      }
      this.#lifetime.signal.throwIfAborted()
      const current = this.#slots.get(key)
      if (current instanceof Promise) {
        const terminal = await interrupted(current, signal)
        if (terminal.running()) return terminal.url
      } else if (current?.running()) return current.url
      slot = current
    }
    if (slot && !(slot instanceof Promise)) {
      await slot.close().catch(() => {})
      if (this.#slots.get(key) === slot) this.#slots.delete(key)
    } else if (slot === null) this.#slots.delete(key)
    // Reserve before the first await. Concurrent openings borrow the same
    // original subject; the captured package is only consumed on admission.
    if (this.#slots.size >= this.#capacity) {
      const expired = Array.from(this.#slots).find(([, value]) => value === null || !(value instanceof Promise) && !value.running())
      if (!expired) throw new HTTPError(429, 'Terminal presentation capacity reached')
      if (expired[1] && !(expired[1] instanceof Promise)) await expired[1].close().catch(() => {})
      this.#slots.delete(expired[0])
    }
    const retire = () => {if (this.#slots.get(key) === pending || this.#slots.get(key) === active) this.#slots.set(key, null)}
    let active: Terminal | undefined
    const pending = this.#start(session, launch, retire, signal).then(terminal => {
      active = terminal
      if (this.#slots.get(key) === pending) this.#slots.set(key, terminal)
      return terminal
    }, error => {if (this.#slots.get(key) === pending) this.#slots.delete(key); throw error})
    this.#slots.set(key, pending)
    return (await interrupted(pending, signal)).url
  }

  async serveWorkspace(workspace: Workspace, runtimeUrl: string, signal: AbortSignal, ready: (url: string) => void) {
    const lifetime = AbortSignal.any([signal, this.#lifetime.signal])
    lifetime.throwIfAborted()
    const view = this.#resource(workspace, runtimeUrl, lifetime)
    this.#workspaces++
    try {
      const url = await view.listen()
      lifetime.throwIfAborted()
      ready(url)
      this.#log?.emit('debug', 'terminal.workspace.opened')
      await aborted(lifetime, view)
    } finally {
      this.#workspaces--
      await view.close()
      this.#log?.emit('debug', 'terminal.workspace.closed')
    }
  }

  #resource(owner: string | Workspace, runtimeUrl: string, signal: AbortSignal, selected?: Workspace) {
    const workspace = typeof owner === 'string' ? selected : owner
    const canAccess = (operation: string) => typeof owner !== 'string' || this.#bridge?.canAccess(owner, operation, signal)
    const canAttach = (target: string) => typeof owner !== 'string' || this.#bridge?.canAttach(owner, target, signal)
    return new View({files: [], resource: {send: async input => {
      if (!isObject(input) || typeof input.operation !== 'string') throw new HTTPError(400, 'Expected terminal host operation')
      if (input.operation === 'pty.open' || input.operation === 'pty.url') {
        if (!workspace || !this.#bridge || !(await canAccess('computer.exec')))
          throw new HTTPError(403, 'Opening a local shell requires computer.exec permission')
        if (input.operation === 'pty.url') {
          if (typeof input.id !== 'string') throw new HTTPError(400, 'Expected a terminal ID')
          const pty = this.#ptys.get(input.id)
          if (!pty || pty.owner !== owner && (typeof pty.owner !== 'string' || !await canAttach(pty.owner)))
            return {url: null}
          return {url: await pty.viewUrl()}
        }
        const {pty} = await this.openPty(owner, {
          ...(typeof input.cols === 'number' && {cols: input.cols}),
          ...(typeof input.rows === 'number' && {rows: input.rows}),
          ...(typeof input.cwd === 'string' && {cwd: input.cwd}),
        }, signal)
        try {return {id: pty.id, url: await pty.viewUrl()}}
        catch (error) {await pty.close(); throw error}
      }
      if (input.operation === 'pty.close' && typeof input.id === 'string') {
        await this.closePty(owner, input.id)
        return {closed: true}
      }
      if (input.operation === 'files.list') {
        if (!workspace || !this.#bridge || !(await canAccess('files.list')))
          throw new HTTPError(403, 'Listing workspace files requires files.list permission')
        const path = typeof input.path === 'string' && input.path ? input.path : '.'
        const limit = typeof input.limit === 'number' && Number.isSafeInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 1000) : 200
        const offset = typeof input.offset === 'number' && Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset : 0
        return await this.#workspaceCall(() => workspace.list(path, limit, signal, offset, true))
      }
      if (input.operation === 'files.read' && typeof input.path === 'string' && input.path) {
        if (!workspace || !this.#bridge || !(await canAccess('files.read_text')))
          throw new HTTPError(403, 'Reading workspace files requires files.read_text permission')
        const offset = typeof input.offset === 'number' && Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset : 0
        const limit = typeof input.limit === 'number' && Number.isSafeInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 1000) : 1000
        if (fileFormat(input.path)?.kind === 'pdf') {
          if (!(await canAccess('pdf.read')))
            throw new HTTPError(403, 'Previewing a PDF requires pdf.read permission')
          const file = await this.#workspaceCall(() => workspace.bytes(input.path as string, signal, pdfLimits.bytes))
          const lines = await pdfPreviewLines(file.content, signal)
          const end = Math.min(offset + limit, lines.length)
          return {path: input.path, content: lines.slice(offset, end).join('\n'), bytes: file.bytes, version: file.version,
            total_lines: lines.length, offset, ...(end < lines.length && {next: end})}
        }
        return await this.#workspaceCall(() => workspace.window(input.path as string, offset, limit, signal))
      }
      if (input.operation === 'files.delete' && typeof input.path === 'string' && input.path) {
        if (!workspace || !this.#bridge || !(await canAccess('files.delete')))
          throw new HTTPError(403, 'Deleting workspace files requires files.delete permission')
        return await this.#workspaceCall(async () => {
          const inspected = await workspace.inspect(input.path as string, signal)
          return await workspace.deletePath(input.path as string, inspected.version, signal)
        })
      }
      if (input.operation === 'session.open' && typeof input.sessionId === 'string') {
        if (!workspace || !this.#bridge || owner === input.sessionId || !await canAttach(input.sessionId)) return {url: null}
        const cols = typeof input.cols === 'number' ? input.cols : 80
        const rows = typeof input.rows === 'number' ? input.rows : 24
        const sibling = await this.#bridge.openSession(input.sessionId, cols, rows, runtimeUrl, signal)
        if (!sibling) return {url: null}
        const url = await this.open(sibling, signal, sibling.launch)
        return {url}
      }
      throw new HTTPError(400, 'Unknown terminal host operation')
    }}}, this.#log)
  }

  async #start(session: Session, launch: Launch, retire: () => void, signal: AbortSignal): Promise<Terminal> {
    const command = launch.command ?? (await terminalLaunch(launch.uiDir))?.command
    if (!command?.length) throw new HTTPError(422, 'This package has no terminal launch command')
    const owned = new AsyncDisposableStack()
    const lifetime = new AbortController()
    const stop = AbortSignal.any([signal, this.#lifetime.signal])
    try {
      const workspace = session.local ? await this.#workspaceFor(session.id, stop) : undefined
      const bridgeView = this.#resource(session.id, session.url, lifetime.signal, workspace)
      owned.defer(() => bridgeView.close())
      const bridgeUrl = await bridgeView.listen()
      let apiUrl: string | undefined
      if (session.local && this.#bridge?.apiHandler) {
        if (!this.#apiUrl) {
          this.#apiListener = new Listener(this.#bridge.apiHandler, 'loopback', 0, undefined, this.#log)
          this.#apiUrl = this.#apiListener.listen()
        }
        apiUrl = await this.#apiUrl
      }
      const env = terminalEnvironment()
      env.LANG ??= utf8Locale
      env.PATH = [dirname(process.execPath), env.PATH].filter(Boolean).join(delimiter)
      const variables = {...env, BERRY_RUNTIME_URL: session.url, BERRY_SERVER_TOKEN: launch.token, BERRY_SESSION_ID: session.id,
        BERRY_TERMINAL_HOST_URL: bridgeUrl,
        ...(workspace && {BERRY_TERMINAL_WORKSPACE: workspace.root}),
        BERRY_TERMINAL_STATE_DIR: this.workspaceDirectory(session.id, workspace?.root, session.remoteScope),
        ...(apiUrl && {BERRY_SESSION_API_URL: apiUrl}),
        BERRY_SDK_MODULE: resolve(import.meta.dirname, '../sdk/node/index' + extname(import.meta.filename))}
      const child = await this.#computer.start({command: command[0]!, args: command.slice(1), cwd: launch.uiDir,
        terminal: terminalSize(launch.cols, launch.rows), bytes: packageLimits.maxArchiveBytes, timeout: null},
      Object.entries(variables).map(([name, value]) => ({name, value})), undefined, stop)
      owned.defer(() => child.stop())
      await interrupted(child.ready, stop)
      const control = terminalControl(child, new SystemClock())
      const view = new View({files: [], resource: control}, this.#log)
      owned.defer(() => control.close())
      owned.defer(() => view.close())
      const url = await view.listen()
      stop.throwIfAborted()
      let closing: Promise<void> | undefined
      let expiry: NodeJS.Timeout | undefined
      const close = () => {
        clearTimeout(expiry)
        lifetime.abort()
        return closing ??= owned.disposeAsync().then(retire)
      }
      // The package may ignore its ports entirely. Its native process must
      // still end with the agent. Only the package's scoped port token crosses
      // into its environment. A lost observer never authorizes a relaunch.
      const log = this.#log?.with({rootId: session.id})
      if (session.ended) {
        void session.ended(lifetime.signal).catch(error => {
          if (!lifetime.signal.aborted) log?.emit('warn', 'terminal.session-unavailable', logError(error))
        }).then(async () => {
          if (lifetime.signal.aborted) return
          // Let the presentation consume the same final port event before withdrawing it.
          await interrupted(child.done, AbortSignal.any([lifetime.signal, AbortSignal.timeout(2000)])).catch(() => {})
          if (!child.finished) await child.stop()
        }).catch(error => log?.emit('warn', 'terminal.stop-unconfirmed', logError(error)))
      }
      const ended = () => {
        lifetime.abort()
        // A one-line program can finish before the first viewer receives its
        // address. Keep the final screen briefly for that admitted reader.
        if (!closing) expiry = setTimeout(() => {void close().catch(error => log?.emit('warn', 'terminal.release-failed', logError(error)))}, finalFrameLifetime).unref()
      }
      void child.done.then(ended, ended)
      return {url, running: () => !child.finished, close}
    } catch (error) {lifetime.abort(); await owned.disposeAsync(); throw error}
  }

  async #workspaceCall<T>(operation: () => Promise<T>): Promise<T> {
    try {return await operation()}
    catch (error) {
      if (error instanceof Refusal) {
        const status = error.message.startsWith('Path does not exist') ? 404 : 400
        throw new HTTPError(status, error.message)
      }
      throw error
    }
  }

  close() {
    this.#lifetime.abort()
    return this.#confirmRelease([
      ...Array.from(this.#ptys.values(), pty => pty.close()),
      ...Array.from(this.#slots.values(), async slot => (await slot)?.close()),
      this.#apiListener?.close(),
    ])
  }

  async #confirmRelease(closing: (Promise<void> | undefined)[]) {
    const results = await Promise.allSettled(closing)
    const errors = results.filter(result => result.status === 'rejected')
    if (errors.length) throw new AggregateError(errors.map(result => result.reason), 'Terminal release is unconfirmed')
  }
}
