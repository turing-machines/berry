import {agUI} from './ag-ui.ts'
import type { Machine } from '../machine/machine.ts'
import type { Clock } from '../machine/control/clock.ts'
import {AdmissionClosed} from '../machine/control/control.ts'
import { Server, type Configuration as ServerConfiguration } from '../server/http.ts'
import { Agents, type Configuration as AgentConfiguration, type Distribution } from '../machine/agents.ts'
import type { HostChannel } from '../server/channel.ts'
import {Logger, logError} from '../utils/log.ts'

// The host owns the running machine. HTTP listeners own only their connections;
// another transport may use the same machine without becoming its lifetime owner.
export class Host {
  readonly #log: Logger
  readonly server: Server
  readonly closed: Promise<void>
  readonly #machine: Machine
  readonly #agents: Agents
  readonly #resources: () => readonly HostChannel[]
  readonly #channels = new Map<HostChannel, {open: HostChannel['open']; close: HostChannel['close']; opened: boolean}>()
  readonly #listeners = new Map<Pick<Server, 'closed' | 'close'>, Server['close']>()
  readonly #unwatch: () => void
  readonly #settle: (error?: unknown) => void
  readonly #finalize: (() => Promise<void>) | undefined
  readonly #release: (() => Promise<void>) | undefined
  readonly #initialization: Promise<void> | undefined
  readonly #residency: (() => Readonly<{busy: boolean; wakeAt?: number}>) | undefined
  #initialized = false
  #activating: Promise<void> | undefined
  #opening: Promise<string> | undefined
  #running: Promise<void> | undefined
  #configuring: Promise<void> | undefined
  #configurationChanged = false
  #ready = false
  #closing: Promise<void> | undefined
  #stopping = false
  #fault: unknown

  constructor(machine: Machine, configuration: AgentConfiguration & ServerConfiguration & Readonly<{distribution?: Distribution}>, clock: Clock, resources: readonly HostChannel[] | (() => readonly HostChannel[]) = [], reset?: () => void, finalize?: () => Promise<void>, log = Logger.silent(), release?: () => Promise<void>, initialization?: Promise<void>, residency?: () => Readonly<{busy: boolean; wakeAt?: number}>) {
    this.#log = log.scope('host').with({machineId: machine.id})
    this.#machine = machine
    this.#finalize = finalize
    this.#release = release
    this.#initialization = initialization
    this.#residency = residency
    const agents = new Agents(machine, { ...(configuration.entry ? {entry: configuration.entry} : {}), limits: configuration.limits,
      ...(configuration.entrySelection ? {entrySelection: configuration.entrySelection} : {}),
      ...(configuration.startup ? {startup: configuration.startup} : {}),
      ...(configuration.executionId ? { executionId: configuration.executionId } : {}) }, clock, configuration.distribution)
    this.#agents = agents
    const supplied = typeof resources === 'function' ? resources : [...resources]
    const channel = agUI(machine, agents)
    this.#resources = () => {
      const current = [...(typeof supplied === 'function' ? supplied() : supplied), channel]
      for (const resource of current) if (!this.#channels.has(resource)) this.#channels.set(resource,
        {open: resource.open?.bind(resource), close: resource.close?.bind(resource), opened: false})
      return current
    }
    this.server = new Server(machine, agents, { token: configuration.token, limits: configuration.limits,
      ...(configuration.bind === undefined ? {} : {bind: configuration.bind}),
      ...(configuration.clientOrigin ? { clientOrigin: configuration.clientOrigin } : {}) }, clock, this.#resources,
      reset ? () => { reset(); setImmediate(() => { void this.close() }) } : undefined, log,
      generation => this.stopWhenIdle(generation), initialization)
    let settle!: (error?: unknown) => void
    this.closed = new Promise<void>((resolve, reject) => { settle = error => error === undefined ? resolve() : reject(error) })
    this.#settle = settle
    void this.closed.catch(() => {})
    this.attach(this.server)
    this.#unwatch = machine.watch(error => { if (error) this.#fail(error); else {this.#configure(); this.#drive()} })
  }

  attach(listener: Pick<Server, 'closed' | 'close'>): void {
    if (this.#stopping) throw new Error('Host is closing')
    if (this.#listeners.has(listener)) return
    this.#listeners.set(listener, listener.close.bind(listener))
    void listener.closed.then(() => { this.#listeners.delete(listener) }, error => this.#fail(error))
  }

  get closing(): boolean {return this.#stopping}

  listen(port = 0): Promise<string> {
    return this.open(server => server.listen(port))
  }

  // The transport publishes this handler before driving work. A private socket
  // and a shared listener mount therefore use the same activation sequence.
  open(serve: (server: Server) => Promise<string>): Promise<string> {
    if (this.#opening || this.#stopping) return Promise.reject(new Error('Host is already opening or closing; cannot listen'))
    return this.#opening = Promise.resolve().then(async () => {
      const started = this.#log.time()
      await this.#openChannels()
      if (this.#stopping) throw new Error('Host is closing')
      const url = await serve(this.server)
      if (this.#stopping) throw new Error('Host is closing')
      this.#log.emit('info', 'host.readable', {durationMs: this.#log.elapsed(started), count: this.#channels.size})
      // Control can drive independently bound preparations. Exact retained
      // Targets still being restored remain pending at the binding owner.
      this.#ready = true
      this.#configure(); this.#drive()
      const activate = async () => {
        if (this.#stopping) return
        await this.#openChannels()
        if (this.#stopping) return
        this.#ready = true
        this.#initialized = true
        this.#configure(); this.#drive()
        this.#log.emit('info', 'host.ready', {durationMs: this.#log.elapsed(started), count: this.#channels.size})
      }
      if (this.#initialization) this.#activating = this.#initialization.then(activate).catch(error => this.#fail(error))
      else await activate()
      return url
    })
  }

  async #openChannels(): Promise<void> {
    for (const resource of this.#resources()) {
      if (this.#stopping) throw new Error('Host is closing')
      const channel = this.#channels.get(resource)!
      if (channel.opened) continue
      channel.opened = true
      await channel.open?.()
    }
  }

  #configure(): void {
    if (!this.#ready || this.#stopping || this.#machine.quiescing) return
    this.#configurationChanged = true
    if (this.#configuring) return
    this.#configuring = Promise.resolve().then(async () => {
      while (this.#configurationChanged && !this.#stopping) {
        this.#configurationChanged = false
        const failed = await this.#agents.renewSelections()
        if (failed.length) this.#log.emit('warn', 'agents.renewal', {outcome: 'failed', count: failed.length})
        await this.#agents.followSelections()
      }
    }).catch(error => this.#fail(error)).finally(() => {
      this.#configuring = undefined
      if (this.#configurationChanged && !this.#stopping) this.#configure()
    })
  }

  #drive(): void {
    if (!this.#ready || this.#running || this.#stopping || this.#machine.quiescing) return
    this.#running = Promise.resolve().then(async () => {
      while (!this.#stopping) {
        const execution = this.#machine.queries.list({ active: true, roots: true, limit: 1 }).items[0]
        if (!execution) return
        await this.#machine.run(execution.id)
      }
    }).catch(error => this.#fail(error)).finally(() => {
      this.#running = undefined
      // A receipt may arrive between observing an idle machine and settling.
      if (!this.#stopping && this.#machine.queries.list({ active: true, roots: true, limit: 1 }).items.length) this.#drive()
    })
  }

  #fail(error: unknown): void {
    if (this.#stopping) return
    if (error instanceof AdmissionClosed && this.#machine.quiescing) return
    this.#log.emit('error', 'host.failed', logError(error))
    this.#fault = error
    void this.close()
  }

  async stopWhenIdle(generation: number): Promise<boolean> {
    if (!this.#ready || this.#stopping) throw new Error('Host is not available for shutdown admission')
    if (!await this.#machine.quiesce(generation)) return false
    // The API may acknowledge admission first. Lost transport cannot reopen it
    // or cancel cleanup. Host.close(), then the outer process/storage owner,
    // establish completion; this boolean never certifies a released writer.
    setImmediate(() => {void this.close()})
    return true
  }

  async hibernate(): Promise<Readonly<{wakeAt?: number}> | undefined> {
    if (!this.#initialized || this.#stopping || !this.#residency) return undefined
    let wakeAt: number | undefined
    const accepted = await this.#machine.quiesce(this.#machine.generation, () => {
      const snapshot = this.#residency!()
      wakeAt = snapshot.wakeAt
      return !snapshot.busy && (wakeAt === undefined || wakeAt > Date.now())
    })
    if (!accepted) return undefined
    await this.close()
    return wakeAt === undefined ? {} : {wakeAt}
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#stopping = true
    // Operation failure remains on closed. Only joined original cleanup can
    // resolve close(); a failed activation need not retain a released writer.
    const failures: unknown[] = []
    const failed = (error: unknown) => {failures.push(error); this.#fault ??= error}
    this.#closing = Promise.resolve().then(async () => {
      const started = this.#log.time()
      try {this.#unwatch()} catch (error) {failed(error)}
      await this.#opening?.catch(error => {this.#fault ??= error})
      const stopped = await Promise.allSettled([...this.#listeners.values()].map(close => Promise.resolve().then(close)))
      for (const result of stopped) if (result.status === 'rejected') failed(result.reason)
      await this.#configuring
      // Current discovery may omit previously opened channels. It cannot replace
      // their original cleanup authority; newly supplied channels are owned too.
      try {this.#resources()} catch (error) {failed(error)}
      try { await this.#machine.close(this.#finalize, async () => {
        // Control has closed admission, while History can still retain exact
        // termination receipts. Resource owners cancel and join acquisition.
        try {await this.#release?.()} catch (error) {failed(error)}
        // Releasing the attachment cancels and joins its acquisition before
        // History closes. Initialization outside that attachment must settle
        // against the same closed Control admission too.
        await this.#initialization?.catch(() => {})
        for (const {close} of [...this.#channels.values()].reverse()) {
          try {await close?.()} catch (error) {failed(error)}
        }
      }) } catch (error) {failed(error)}
      await this.#running
      await this.#activating
      this.#log.emit(this.#fault === undefined ? 'info' : 'error', 'host.closed', {durationMs: this.#log.elapsed(started),
        outcome: this.#fault === undefined ? 'completed' : 'failed'})
      if (failures.length === 1) throw failures[0]
      if (failures.length) throw new AggregateError(failures, 'Host cleanup is unconfirmed')
    }).then(() => this.#settle(this.#fault), error => {
      this.#settle(this.#fault ?? error)
      throw error
    })
    void this.#closing.catch(() => {})
    return this.#closing
  }
}
