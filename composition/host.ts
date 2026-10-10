import {agUI} from './ag-ui.ts'
import type { Machine } from '../machine/machine.ts'
import type { Clock } from '../machine/control/clock.ts'
import { Server, type Configuration as ServerConfiguration } from '../server/http.ts'
import { Agents, type Configuration as AgentConfiguration } from '../machine/agents.ts'
import type { HostChannel } from '../server/channel.ts'

// The host owns the running machine. HTTP listeners own only their connections;
// another transport may use the same machine without becoming its lifetime owner.
export class Host {
  readonly server: Server
  readonly closed: Promise<void>
  readonly #machine: Machine
  readonly #resources: () => readonly HostChannel[]
  readonly #listeners = new Set<Pick<Server, 'closed' | 'close'>>()
  readonly #unwatch: () => void
  readonly #settle: (error?: unknown) => void
  #running: Promise<void> | undefined
  #ready = false
  #closing: Promise<void> | undefined
  #stopping = false
  #fault: unknown

  constructor(machine: Machine, configuration: AgentConfiguration & ServerConfiguration, clock: Clock, resources: readonly HostChannel[] | (() => readonly HostChannel[]) = [], reset?: () => void) {
    this.#machine = machine
    const agents = new Agents(machine, { ...(configuration.entry ? {entry: configuration.entry} : {}), limits: configuration.limits,
      ...(configuration.entrySelection ? {entrySelection: configuration.entrySelection} : {}),
      ...(configuration.startup ? {startup: configuration.startup} : {}),
      ...(configuration.executionId ? { executionId: configuration.executionId } : {}) }, clock)
    const source = typeof resources === 'function' ? resources : () => resources, channel = agUI(machine, agents)
    this.#resources = () => [...source(), channel]
    this.server = new Server(machine, agents, { token: configuration.token, limits: configuration.limits,
      ...(configuration.bind === undefined ? {} : {bind: configuration.bind}),
      ...(configuration.clientOrigin ? { clientOrigin: configuration.clientOrigin } : {}) }, clock, this.#resources,
      reset ? () => { reset(); setImmediate(() => { void this.close() }) } : undefined)
    let settle!: (error?: unknown) => void
    this.closed = new Promise<void>((resolve, reject) => { settle = error => error === undefined ? resolve() : reject(error) })
    this.#settle = settle
    void this.closed.catch(() => {})
    this.attach(this.server)
    this.#unwatch = machine.watch(error => { if (error) this.#fail(error); else this.#drive() })
  }

  attach(listener: Pick<Server, 'closed' | 'close'>): void {
    if (this.#stopping) throw new Error('Host is closing')
    this.#listeners.add(listener)
    void listener.closed.then(() => { this.#listeners.delete(listener) }, error => this.#fail(error))
  }

  async listen(port = 0): Promise<string> {
    for (const resource of this.#resources()) await resource.open?.()
    const url = await this.server.listen(port)
    this.#ready = true
    this.#drive()
    return url
  }

  #drive(): void {
    if (!this.#ready || this.#running || this.#stopping) return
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
    this.#fault = error
    void this.close()
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#stopping = true
    this.#unwatch()
    this.#closing = (async () => {
      const stopped = await Promise.allSettled([...this.#listeners].map(listener => listener.close()))
      for (const result of stopped) if (result.status === 'rejected') this.#fault ??= result.reason
      for (const resource of [...this.#resources()].reverse()) {
        try { await resource.close?.() } catch (error) { this.#fault ??= error }
      }
      try { await this.#machine.close() } catch (error) { this.#fault ??= error }
      await this.#running
      this.#settle(this.#fault)
    })()
    return this.#closing
  }
}
