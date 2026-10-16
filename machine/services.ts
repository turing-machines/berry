import { hasKeys, isObject } from '../utils/object.ts'
import { address, immutable, type Json } from './memory/value.ts'
import type { State } from './history/state.ts'
import {Logger, logError} from '../utils/log.ts'
import type {Clock} from './control/clock.ts'

// Admission refusals precede host effects. IO/storage failures remain uncertain.
export class ServiceRefusal extends Error {}
export class ServiceUncertain extends Error {}

export type ServiceIO = Readonly<{
  bytes: number
  read(signal: AbortSignal, after?: number): Promise<Readonly<{ cursor: number; content: Json; closed: boolean }>>
  acknowledge(cursor: number): void | Promise<void>
  write(chars: string, end: boolean, signal: AbortSignal): Promise<void>
}>
export type ServiceIOUse = Readonly<{io: ServiceIO; signal: AbortSignal; incarnation: number; recovered: boolean; done?: Promise<void>; close(): Promise<void>}>
// An application network endpoint is independent of a graphical presentation.
// It names access to this running incarnation, not permission to publish it.
export type ServiceEndpoint = Readonly<{protocol: 'http'; url: string}>
export type ServiceEndpointUse = Readonly<{endpoint: ServiceEndpoint; signal: AbortSignal; incarnation: number}>
export type ServiceHandle = Readonly<{
  read(): Json | Promise<Json>
  close(): Promise<void>
  done?: Promise<void>
  io?: ServiceIO
  endpoint?: ServiceEndpoint
  // Bounded terminal evidence from the original owner, after done/close. This
  // is retained in the existing service record, never a periodic media journal.
  result?(): Json
}>
// Recovery either attaches the original owner or supplies positive termination
// evidence. Missing contact is neither of these and must remain uncertain.
export type ServiceRecovery = ServiceHandle | Readonly<{stopped: Json}>
export type ServiceDriver = Readonly<{
  name: string
  version: string
  // Every use is a session of its starter, such as a negotiated media call:
  // Services never restarts it and it ends with the host that ran it.
  temporary?: true
  validate(configuration: Json): Promise<void>
  start(id: string, configuration: Json, signal: AbortSignal, serviceId: string): Promise<ServiceHandle>
  // Authenticate and observe the original resource. This operation must never
  // launch a replacement, even when the previous start had no acknowledgement.
  recover?(id: string, configuration: Json, signal: AbortSignal, desired: Service['desired'], serviceId: string): Promise<ServiceRecovery>
  inspect?(id: string, configuration: Json): Promise<Json | undefined>
}>
// A service is desired state. While desired is running, Services converges it
// to running through every exit and every restart of the host or the machine,
// until an explicit stop, and never starts a successor while the original may
// live (Kubernetes' restartPolicy Always, Erlang's permanent child). Finite
// work is not a service. A temporary use is never restarted.
export type Service = Readonly<{
  id: string
  name: string
  driver: string
  binding: string
  configuration: Json
  temporary?: true
  // Consecutive convergence attempts since the last stable run: the exponent
  // of the delay before the next one.
  restarts?: number
  incarnation?: number
  replaces?: string
  instanceId?: string
  component?: Readonly<{id: string; version: number}>
  desired: 'running' | 'stopped'
  status: 'starting' | 'running' | 'stopped' | 'completed' | 'failed' | 'unknown'
  reason?: string
  result?: Json
}>

// Pin the admitted implementation without freezing the driver's live owner.
export function captureServiceDriver(driver: ServiceDriver): ServiceDriver {
  const {name, version, temporary, validate, start, recover, inspect} = driver
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name) || !version || temporary !== undefined && temporary !== true
    || typeof validate !== 'function' || typeof start !== 'function'
    || recover !== undefined && typeof recover !== 'function' || inspect !== undefined && typeof inspect !== 'function')
    throw new Error('Invalid service driver')
  return Object.freeze({name, version, ...(temporary ? {temporary} : {}), validate: validate.bind(driver), start: start.bind(driver),
    ...(recover ? {recover: recover.bind(driver)} : {}), ...(inspect ? {inspect: inspect.bind(driver)} : {})})
}
type Store = Pick<State, 'get' | 'set'>
const serviceId = (requestId: string) => `service:${address(requestId).slice(7)}`
type ServiceEnd = 'completed' | 'failed' | 'unknown'
const processIdentity = (record: Service) => record.incarnation ? `${record.id}/incarnation/${record.incarnation}` : record.id
// Kubernetes' container restart backoff: the delay doubles up to five minutes,
// and ten minutes of running forget the streak. The attempt after a host
// start is immediate; every later one waits.
const restartDelay = (restarts: number) => Math.min(300000, 1000 * 2 ** Math.min(restarts, 9))
const stableRun = 600000
const seconds = (milliseconds: number) => `${Math.round(milliseconds / 1000)} s`
const mayLive = (record: Service) => ['starting', 'running', 'unknown'].includes(record.status)

// One retained record. `restore` and `restart` are retired fields of earlier
// records, read and dropped: every service is permanent with one restart
// policy. Only a component's own use that declared restore:false, a connection
// opened for one call, keeps that meaning as a temporary use.
function retainedService(value: unknown): Service {
  if (!isObject(value) || !hasKeys(value, ['id', 'name', 'driver', 'binding', 'configuration', 'desired', 'status'],
      ['temporary', 'restarts', 'incarnation', 'reason', 'result', 'replaces', 'instanceId', 'component', 'restore', 'restart'])
    || value.temporary !== undefined && value.temporary !== true
    || value.restore !== undefined && typeof value.restore !== 'boolean' || value.restart !== undefined && !isObject(value.restart)
    || [value.restarts, value.incarnation].some(number => number !== undefined && (!Number.isSafeInteger(number) || Number(number) < 0))
    || typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.driver !== 'string' || typeof value.binding !== 'string'
    || !['running', 'stopped'].includes(String(value.desired))
    || !['starting', 'running', 'stopped', 'completed', 'failed', 'unknown'].includes(String(value.status))
    || value.reason !== undefined && typeof value.reason !== 'string'
    || value.replaces !== undefined && (typeof value.replaces !== 'string' || !value.replaces || value.replaces === value.id)
    || value.instanceId !== undefined && (typeof value.instanceId !== 'string' || !value.instanceId)
    || value.component !== undefined && (!isObject(value.component) || !hasKeys(value.component, ['id', 'version'])
      || typeof value.component.id !== 'string' || !value.component.id || !Number.isSafeInteger(value.component.version) || Number(value.component.version) < 1)) throw new Error('Invalid retained service')
  const {restore, restart: _retired, ...current} = value
  return immutable({...current, ...restore === false && current.component !== undefined ? {temporary: true} : {}}) as Service
}

// One admitted use owns construction through joined release. The persistent
// service intent stays in Services; the supplier still owns its actual resource.
class ServiceUse {
  readonly #lifetime = new AbortController()
  readonly #availability = new AbortController()
  readonly signal: AbortSignal
  readonly endpointSignal: AbortSignal
  readonly #opening: Promise<void>
  #handle: Readonly<Pick<ServiceHandle, 'read' | 'result' | 'io' | 'done' | 'endpoint'>> | undefined
  #release: (() => Promise<void>) | undefined
  #closing: Promise<void> | undefined
  #ended: ServiceEnd | undefined
  #stopped: Readonly<{evidence: Json}> | undefined

  readonly recovered: boolean
  constructor(owner: AbortSignal, open: (signal: AbortSignal) => Promise<ServiceRecovery>, ended: (status: ServiceEnd, error?: unknown) => void, recovered = false) {
    this.recovered = recovered
    this.signal = AbortSignal.any([owner, this.#lifetime.signal])
    this.endpointSignal = AbortSignal.any([this.signal, this.#availability.signal])
    this.#opening = Promise.resolve().then(async () => {
      this.signal.throwIfAborted()
      const handle = await open(this.signal)
      if ('stopped' in handle) {
        const evidence = immutable(handle.stopped)
        if (JSON.stringify(evidence).length > 32768) throw new Error('Oversized service termination evidence')
        this.#stopped = {evidence}
        return
      }
      this.#release = handle.close.bind(handle)
      const endpoint = handle.endpoint && immutable(handle.endpoint)
      if (endpoint) {
        const url = new URL(endpoint.url)
        if (endpoint.protocol !== 'http' || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
          throw new ServiceRefusal('Invalid HTTP service endpoint')
      }
      // Capture methods, not the supplier's mutable fields or heap lifetime.
      const io = handle.io
      this.#handle = Object.freeze({read: handle.read.bind(handle), ...(handle.done ? {done: handle.done} : {}),
        ...(endpoint ? {endpoint} : {}),
        ...(handle.result ? {result: handle.result.bind(handle)} : {}),
        ...(io ? {io: Object.freeze({bytes: io.bytes, read: io.read.bind(io),
          acknowledge: io.acknowledge.bind(io), write: io.write.bind(io)})} : {})})
      const complete = (error?: unknown) => {
        if (this.signal.aborted) return
        this.#ended = error === undefined ? 'completed' : error instanceof ServiceUncertain ? 'unknown' : 'failed'
        this.#availability.abort(new ServiceRefusal('The original service execution ended'))
        ended(this.#ended, error)
      }
      void handle.done?.then(() => complete(), error => complete(error))
    })
  }
  get handle() {return this.#handle}
  get acquired(): boolean {return this.#release !== undefined}
  get ended() {return this.#ended}
  get stopped() {return this.#stopped}
  async open(): Promise<void> {await this.#opening; this.signal.throwIfAborted()}
  close(): Promise<void> {
    if (this.#closing) return this.#closing
    // Publish the release before abort listeners can reenter this owner.
    this.#closing = Promise.resolve().then(async () => {
      await this.#opening.catch(() => {})
      await this.#release?.()
    })
    this.#lifetime.abort(new ServiceRefusal('Service use is closing'))
    return this.#closing
  }
}

// History-backed intent and disposable host handles have distinct owners. This
// controller never substitutes a retained PID or port for a live driver handle.
export class Services {
  readonly #log: Logger
  readonly #state: Store
  readonly #drivers: ReadonlyMap<string, ServiceDriver>
  readonly #implementations = new Map<string, ServiceDriver>()
  readonly #selected: (owner: NonNullable<Service['component']>) => boolean
  readonly #live = new Map<string, ServiceUse>()
  readonly #lifetime = new AbortController()
  #records: readonly Service[] = []
  #version = 0
  #opening: Promise<void> | undefined
  readonly #operations = new Map<string, Promise<void>>()
  #recording: Promise<void> = Promise.resolve()
  #queued = 0
  #closing: Promise<void> | undefined
  #fault: string | undefined
  readonly #clock: Clock
  // The next convergence attempt of each service, cancelled by its stop.
  readonly #restarting = new Map<string, {abort: AbortController; done: Promise<void>}>()
  // When each live incarnation started running, in this host lifetime only.
  readonly #since = new Map<string, number>()
  readonly #listeners = new Set<(record: Service) => void>()
  readonly #consumers = new WeakMap<ServiceUse, AbortSignal>()
  readonly #resolveDriver: ((name: string, version: string) => Promise<ServiceDriver | undefined>) | undefined

  get error(): string | undefined { return this.#fault }

  // A resident handle, acquisition or pending restart belongs to this owner
  // until its original release completes. An idle conversation alone cannot
  // release that resource.
  get resident(): boolean {return !!this.#fault || !!this.#live.size || !!this.#queued || !!this.#restarting.size}

  constructor(state: Store, drivers: readonly ServiceDriver[], clock: Clock, selected: (owner: NonNullable<Service['component']>) => boolean = () => false, log = Logger.silent(),
    resolveDriver?: (name: string, version: string) => Promise<ServiceDriver | undefined>) {
    this.#clock = clock
    this.#resolveDriver = resolveDriver
    this.#log = log.scope('service')
    drivers = drivers.map(captureServiceDriver)
    if (new Set(drivers.map(driver => driver.name)).size !== drivers.length) throw new Error('Invalid service drivers')
    this.#state = state
    this.#drivers = new Map(drivers.map(driver => [driver.name, driver]))
    for (const driver of drivers) this.#implementations.set(address([driver.name, driver.version]), driver)
    this.#selected = selected
  }

  open(): Promise<void> {
    return this.#opening ??= this.#load()
  }

  async #load(): Promise<void> {
    if (this.#closing) throw new ServiceRefusal('Services are closing')
    const saved = await this.#state.get('machine.services', 'entries')
    this.#version = saved.version
    if (saved.value !== null) {
      if (!Array.isArray(saved.value) || saved.value.length > 64) throw new Error('Invalid retained services')
      this.#records = saved.value.map(retainedService)
      if (new Set(this.#records.map(record => record.id)).size !== this.#records.length) throw new Error('Duplicate retained service')
    }
    // Converge each original service independently and at once. Loading
    // retained intent does not join driver IO; consumers join only their own.
    for (const record of this.#records) this.#converge(record, 0)
  }

  // Schedule the next convergence attempt of one service. Every wait is
  // cancelled by its stop or by shutdown; there is at most one per service.
  #converge(record: Service, delay = restartDelay(record.restarts ?? 0)): void {
    if (this.#closing || this.#fault || this.#lifetime.signal.aborted || this.#restarting.has(record.id)) return
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, this.#lifetime.signal])
    const done = (async () => {
      if (delay) await this.#clock.wait(delay, signal)
      await this.#serialize(record.id, async () => {
        signal.throwIfAborted()
        this.#restarting.delete(record.id)
        await this.#attempt(record.id)
      })
    })().catch(error => {
      if (!signal.aborted && !this.#closing) this.#log.emit('warn', 'service.recovery_failed', {...logError(error), targetId: record.id})
    }).finally(() => {if (this.#restarting.get(record.id)?.abort === abort) this.#restarting.delete(record.id)})
    this.#restarting.set(record.id, {abort, done})
  }

  // One convergence step under the service's serialization: attach the
  // original or prove that it ended, then start the next incarnation.
  async #attempt(id: string): Promise<void> {
    let record = this.#records.find(item => item.id === id)
    if (!record || this.#lifetime.signal.aborted) return
    const live = this.#live.get(id)
    if (live && !live.ended) return
    if (live) {
      // An ended use holds nothing to keep; its outcome is already recorded
      // and the driver's recovery below establishes what remains.
      await live.close().catch(() => {})
      this.#live.delete(id)
    }
    // Component removal or update revokes intent before any driver can
    // attach or start. Only the existing driver can confirm physical cleanup.
    if (record.component && !this.#selected(record.component) && record.desired !== 'stopped') record = await this.#save({...record, desired: 'stopped'})
    let driver: ServiceDriver | undefined
    try {driver = await this.#driver(record)}
    catch (error) {
      if (this.#closing || this.#fault || this.#lifetime.signal.aborted) return
      await this.#save({...record, status: mayLive(record) ? 'unknown' : 'failed', reason: error instanceof Error ? error.message : 'Service driver is unavailable'})
      return
    }
    // A temporary use ended with the host that ran it: its session is gone.
    if (record.desired === 'running' && (record.temporary || driver?.temporary)) record = await this.#save({...record, desired: 'stopped'})
    if (record.desired === 'stopped') {
      if (!mayLive(record)) return
      if (driver?.recover) await this.#start(record, driver, true)
      else await this.#save({...record, status: 'unknown', reason: 'Stop is requested but the original service owner is unavailable; termination is unconfirmed'})
      return
    }
    if (!driver) {
      await this.#save({...record, status: mayLive(record) ? 'unknown' : 'failed', reason: 'Service driver is unavailable or changed; no replacement was started'})
      return
    }
    if (['failed', 'completed', 'unknown'].includes(record.status)) record = {...record, restarts: (record.restarts ?? 0) + 1}
    let current: Service
    try {
      if (!mayLive(record)) current = await this.#start({...record, incarnation: (record.incarnation ?? 0) + 1}, driver)
      else if (driver.recover) current = await this.#start(record, driver, true)
      else {
        await this.#save({...record, status: 'unknown', reason: 'Previous host resource is unconfirmed; no replacement was started'})
        return
      }
    } catch (error) {
      // Capacity refused the attempt before any launch, or construction and
      // its cleanup are both unconfirmed: the saved status keeps that apart.
      if (this.#closing || this.#fault) return
      const saved = this.#records.find(item => item.id === id)!, held = {...saved, restarts: record.restarts ?? 0}
      current = await this.#save({...held, status: mayLive(saved) ? 'unknown' : 'failed',
        reason: (error instanceof Error ? error.message : 'Service recovery failed') + this.#next({...held, status: mayLive(saved) ? 'unknown' : 'failed'})})
    }
    if (current.desired === 'running' && !this.#live.has(id)) this.#converge(current)
  }

  // The exact admitted implementation of a record, or undefined.
  async #driver(record: Service): Promise<ServiceDriver | undefined> {
    const key = address([record.driver, record.binding])
    if (!this.#implementations.has(key) && this.#resolveDriver) {
      const resolved = await this.#resolveDriver(record.driver, record.binding)
      this.#lifetime.signal.throwIfAborted()
      if (resolved) {
        const exact = captureServiceDriver(resolved)
        if (exact.name !== record.driver || exact.version !== record.binding) throw new Error('Resolved service driver differs from its original admission')
        this.#implementations.set(key, exact)
      }
    }
    return this.#implementations.get(key)
  }

  // The visible promise of the next attempt, written with the failure itself.
  #next(record: Service): string {
    return record.desired !== 'running' || record.temporary ? ''
      : `. Services ${mayLive(record) ? 'checks the original process again' : 'restarts it'} in ${seconds(restartDelay(record.restarts ?? 0))}`
  }

  // An installation can bring a retained driver at any time, also after the
  // records were loaded: every service waiting for that exact driver then
  // converges. Refusing a late driver ended the whole runtime when a retained
  // agent's delegated bindings activated after Services had opened.
  retain(driver: ServiceDriver): void {
    driver = captureServiceDriver(driver)
    if (!this.#drivers.has(driver.name) || !driver.version) throw new Error('Cannot retain this service driver')
    const key = address([driver.name, driver.version])
    if (this.#implementations.has(key)) return
    this.#implementations.set(key, driver)
    void this.#opening?.then(() => {
      for (const {id, driver, binding} of this.#records) {
        if (address([driver, binding]) !== key) continue
        // The awaited driver is here: a pending backoff gives way to an attempt now.
        const pending = this.#restarting.get(id)
        pending?.abort.abort()
        void (pending?.done ?? Promise.resolve()).then(() => {
          const current = this.#records.find(item => item.id === id)
          if (current) this.#converge(current, 0)
        })
      }
    }, () => {})
  }

  // A start admits a service, which then stays desired until it is stopped.
  // A temporary use belongs to the starter's session and is never restarted.
  async start(name: string, driverName: string, configuration: Json, requestId: string, signal?: AbortSignal, instanceId?: string, component?: Service['component'], replace?: string, binding?: string, temporary = false): Promise<Service> {
    configuration = immutable(configuration)
    component = component === undefined ? undefined : immutable(component)
    await this.open()
    const id = serviceId(requestId)
    return this.#serialize(replace === undefined ? id : [id, replace], async () => {
      this.#lifetime.signal.throwIfAborted()
      signal?.throwIfAborted()
      if (!name || name.length > 128 || !requestId || requestId.length > 256 || typeof temporary !== 'boolean') throw new Error('Invalid service start')
      const driver = binding === undefined ? this.#drivers.get(driverName) : this.#implementations.get(address([driverName, binding]))
      if (!driver) throw new Error('Unknown service driver')
      const prior = this.#records.find(record => record.id === id)
      this.#checkComponent(component)
      if (instanceId !== undefined && !instanceId.trim()) throw new Error('Invalid service instance identity')
      const definition = { name, driver: driverName, binding: driver.version, configuration, ...(temporary || driver.temporary ? {temporary: true as const} : {}),
        ...(replace === undefined ? {} : {replaces: replace}),
        ...(instanceId === undefined ? {} : {instanceId}), ...(component === undefined ? {} : {component}) }
      if (prior) {
        const { id: _, desired: __, status: ___, reason: ____, result: _____, restarts: ______, incarnation: _______, ...original } = prior
        if (address(original) !== address(definition)) throw new Error('Service request identity was already used with another definition')
        return prior
      }
      const previous = replace === undefined ? undefined : this.#records.find(record => record.id === replace)
      if (replace !== undefined && (!previous || previous.component || previous.driver !== driverName)) throw new ServiceRefusal('Replacement requires the exact ID of an existing application service using the same driver. No service was changed.')
      if (previous && this.#records.some(record => record.replaces === previous.id)) throw new ServiceRefusal('This service already has a replacement. Inspect services and use that exact successor ID for another revision; no service was changed.')
      if (previous && ['starting', 'unknown'].includes(previous.status)) throw new ServiceRefusal('The previous service is not confirmed. Inspect or stop its original owner before replacing it; no replacement was started.')
      if (this.#records.length >= 64 || this.#records.filter(record => record.id !== previous?.id && record.desired === 'running' && !['failed', 'completed'].includes(record.status)).length >= 8) throw new Error('Service capacity reached')
      await driver.validate(definition.configuration)
      this.#lifetime.signal.throwIfAborted()
      signal?.throwIfAborted()
      // Validate first, then revoke and join the exact previous resource before
      // launch. The existing History records each fact; no name/program registry
      // can redirect this operation or silently stop a separate copy.
      if (previous && (await this.#stop(previous.id)).status !== 'stopped') throw new ServiceRefusal('Previous service termination is unconfirmed; no replacement was started.')
      this.#lifetime.signal.throwIfAborted()
      signal?.throwIfAborted()
      const record: Service = { id, ...definition, desired: 'running', status: 'starting' }
      const started = await this.#start(record, driver)
      if (!this.#live.has(id) && !started.temporary) this.#converge(started)
      return started
    }, signal)
  }

  async stop(id: string): Promise<Service> {
    await this.open()
    return this.#serialize(id, () => this.#stop(id))
  }

  // Explicit operator evidence can resolve a retained application owner for
  // which automatic recovery has no historical proof. It grants no launch,
  // invents no exit code and cannot override a currently acquired resource.
  async reconcile(id: string, incarnation: number, reason: string): Promise<Service> {
    await this.open()
    return this.#serialize(id, async () => {
      this.#lifetime.signal.throwIfAborted()
      if (!Number.isSafeInteger(incarnation) || incarnation < 0 || typeof reason !== 'string' || !reason.trim() || reason.length > 4096)
        throw new ServiceRefusal('Service reconciliation requires its exact incarnation and a bounded termination explanation')
      const record = this.#records.find(item => item.id === id)
      if (!record || record.component || (record.incarnation ?? 0) !== incarnation || this.#live.has(id))
        throw new ServiceRefusal('Only an unacquired application service in its original incarnation can be reconciled')
      const evidence = {reconciliation: {incarnation, reason}}
      if (record.status === 'stopped' && record.desired === 'stopped' && address(record.result ?? null) === address(evidence)) return record
      if (record.status !== 'unknown') throw new ServiceRefusal('Only unknown service termination requires reconciliation')
      this.#restarting.get(id)?.abort.abort()
      const {reason: _, ...held} = record
      return this.#save({...held, desired: 'stopped', status: 'stopped', result: evidence})
    })
  }

  async resume(id: string): Promise<Service> {
    await this.open()
    return this.#serialize(id, async () => {
      this.#lifetime.signal.throwIfAborted()
      const record = this.#records.find(item => item.id === id)
      if (!record || record.component || record.status !== 'stopped' || this.#live.has(id))
        throw new ServiceRefusal('Resume requires a stopped application service')
      const driver = this.#implementations.get(address([record.driver, record.binding]))
      if (!driver) throw new ServiceRefusal('The original service driver is unavailable; review a replacement configuration')
      if (this.#records.filter(item => item.id !== id && item.desired === 'running' && !['failed', 'completed'].includes(item.status)).length >= 8)
        throw new ServiceRefusal('Service capacity reached')
      const {restarts: _, ...held} = record
      const started = await this.#start({...held, desired: 'running', incarnation: (record.incarnation ?? 0) + 1}, driver)
      if (!this.#live.has(id) && !started.temporary) this.#converge(started)
      return started
    })
  }

  async #stop(id: string): Promise<Service> {
    const record = this.#records.find(record => record.id === id)
    if (!record) throw new ServiceRefusal("Unknown service ID. No stop was performed. Copy the exact id from machine.service.start or machine.service.inspect; names, driver bindings and execution IDs are not service IDs.")
    // Revocation is durable before cleanup. A lost stop acknowledgement must
    // never restore a service the owner asked to stop.
    await this.#save({ ...record, desired: 'stopped' })
    this.#restarting.get(id)?.abort.abort()
    const live = this.#live.get(id)
    if (!live && mayLive(record)) {
      // Attach the original only to stop it, or record proof that it ended.
      const driver = await this.#driver(record)
      if (driver?.recover) return this.#start({...record, desired: 'stopped'}, driver, true)
      return this.#save({ ...record, desired: 'stopped', status: 'unknown', reason: 'Stop requested; previous host resource termination is unconfirmed' })
    }
    if (live) {
      try {await live.close(); this.#live.delete(id)}
      catch (error) {
        await this.#save({...record, ...this.#result(live.handle), desired: 'stopped', status: 'unknown', reason: error instanceof Error ? error.message : 'Service termination is unconfirmed'})
        throw error
      }
    }
    const { reason: _, ...held } = record
    return this.#save({ ...held, ...this.#result(live?.handle), desired: 'stopped', status: 'stopped' })
  }

  // Existing owner state only: no handle reads or new host probes during a Step.
  // Configuration/output can contain private data and require explicit inspection.
  observe(requestId: string): Json | undefined {
    const record = this.#records.find(item => item.id === serviceId(requestId))
    if (!record) return undefined
    return immutable({id: record.id, name: record.name, desired: record.desired, status: record.status,
      ...(this.#fault ? {status: 'unknown', reason: 'Service storage is unavailable'} : record.reason ? {reason: record.reason} : {})})
  }

  // The live observation of one service, read from its handle; undefined when nothing runs.
  async read(id: string): Promise<Json | undefined> {
    await this.#ready(id)
    const live = this.#live.get(id)
    return live?.handle ? await live.handle.read() : undefined
  }

  // Borrow only an actually acquired endpoint. Optional ingress components and
  // other callers must detach when this use ends; they own their own route and
  // access policy. Closing a route never closes or restarts the application.
  async endpoint(id: string, consumer: AbortSignal): Promise<ServiceEndpointUse> {
    await this.#ready(id, consumer)
    consumer.throwIfAborted()
    const record = this.#records.find(item => item.id === id), live = this.#live.get(id)
    if (this.#closing || this.#fault || record?.desired !== 'running' || record.status !== 'running'
      || !live?.handle?.endpoint || live.endpointSignal.aborted) throw new ServiceRefusal('Service endpoint is unavailable')
    return {endpoint: live.handle.endpoint, incarnation: record.incarnation ?? 0,
      signal: AbortSignal.any([live.endpointSignal, consumer])}
  }
  // Read retained ownership/admission without invoking unrelated live drivers.
  async record(id: string): Promise<Service | undefined> {
    await this.#ready(id)
    return this.#records.find(record => record.id === id)
  }

  async list(): Promise<Json[]> {
    await this.open()
    return Promise.all(this.#records.map(async record => {
      const live = this.#live.get(record.id)
      const selected = {...record, incarnation: record.incarnation ?? 0}
      try {
        const driver = this.#implementations.get(address([record.driver, record.binding]))
        const observation = live ? await live.handle?.read() : this.#operations.has(record.id) ? undefined
          : driver?.version === record.binding ? await driver.inspect?.(processIdentity(record), record.configuration) : undefined
        return {...selected, ...(live?.handle?.endpoint && !live.endpointSignal.aborted ? {endpoint: live.handle.endpoint.protocol} : {}), ...(observation === undefined ? {} : {observation})}
      }
      catch (error) { return { ...selected, observation: { status: 'failed', reason: error instanceof Error ? error.message : 'Service observation failed' } } }
    }))
  }

  // The caller retains this exact live handle, never a lookup that can redirect
  // a delayed write to a replacement process after restart.
  async io(id: string, consumer: AbortSignal, session: 'resume' | 'fresh' = 'resume'): Promise<ServiceIOUse> {
    await this.open()
    return this.#serialize(id, async () => {
      let record = this.#records.find(item => item.id === id), live = this.#live.get(id)
      const held = live && this.#consumers.get(live)
      if (held && !held.aborted && held !== consumer) throw new ServiceRefusal('Service IO already has a consumer')
      consumer.throwIfAborted()
      // Byte transport recovery is not protocol-session recovery. A consumer
      // that cannot resume asks here under the service's existing serialization.
      if (session === 'fresh' && !this.#closing && !this.#fault && record?.desired === 'running'
        && (record.status === 'stopped' || record.status === 'running' && live?.recovered && (!held || held.aborted))) {
        record = await this.#restart(id)
        live = this.#live.get(id)
      }
      if (this.#closing || this.#fault || record?.desired !== 'running' || record.status !== 'running'
        || !live?.handle?.io || live.signal.aborted) throw new ServiceRefusal('Service IO is unavailable')
      consumer.throwIfAborted()
      this.#consumers.set(live, consumer)
      const original = live, handle = live.handle, io = handle.io!, signal = AbortSignal.any([original.signal, consumer])
      return {io: {bytes: io.bytes,
        read: (request, after) => {signal.throwIfAborted(); return io.read(AbortSignal.any([signal, request]), after)},
        write: (chars, end, request) => {signal.throwIfAborted(); return io.write(chars, end, AbortSignal.any([signal, request]))},
        acknowledge: cursor => {signal.throwIfAborted(); return io.acknowledge(cursor)}},
        signal, incarnation: record.incarnation ?? 0, recovered: original.recovered,
        ...(handle.done ? {done: handle.done} : {}), close: () => this.#closing ? original.close() : this.#serialize(id, async () => {
          // This lease can close only its original incarnation, never a replacement.
          if (this.#consumers.get(original) !== consumer) throw new ServiceRefusal('Service IO ownership changed; the current consumer was not stopped')
          try {await original.close()}
          catch (error) {
            if (this.#live.get(id) === original) await this.#save({...this.#records.find(item => item.id === id)!,
              status: 'unknown', reason: 'Original service cleanup is unconfirmed'})
            throw error
          }
          if (this.#live.get(id) === original) {
            this.#live.delete(id)
            const current = this.#records.find(item => item.id === id)!
            await this.#save({...current, ...this.#result(handle), status: 'stopped'})
          }
        })}
    }, consumer)
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#closing = Promise.resolve().then(async () => {
      await this.#opening?.catch(() => {})
      await Promise.all(this.#operations.values())
      await Promise.all([...this.#restarting.values()].map(item => item.done))
      this.#listeners.clear()
      const owned = new Map(this.#live), failures = new Map<string, unknown>()
      await Promise.all([...owned].map(async ([id, live]) => {
        try {await live.close(); this.#live.delete(id)} catch (error) {failures.set(id, error)}
      }))
      // Physical cleanup always runs, even when storage is unavailable. Failed
      // release remains unknown in the same intent record, never a new registry.
      const errors: unknown[] = [...failures.values()]
      for (const record of this.#records) {
        const live = owned.get(record.id), failure = failures.get(record.id)
        if (!live) continue
        try {
          if (failures.has(record.id)) await this.#save({...record, ...this.#result(live.handle), status: 'unknown',
            reason: failure instanceof Error ? failure.message : 'Service termination is unconfirmed'})
          else if (record.status === 'running') await this.#save({...record, ...this.#result(live.handle), status: live.ended ?? 'stopped'})
        } catch (error) {errors.push(error)}
      }
      if (errors.length) throw new AggregateError(errors, 'Service cleanup is unconfirmed')
    })
    this.#lifetime.abort(new ServiceRefusal('Services are closing'))
    return this.#closing
  }

  async #start(record: Service, driver: ServiceDriver, recovery = false): Promise<Service> {
    const started = this.#log.time()
    const { reason: _, result: __, ...definition } = record
    if (record.desired !== 'stopped') await this.#save({ ...definition, status: 'starting' })
    let dispatched = false
    const use = new ServiceUse(this.#lifetime.signal, async signal => {
      if (!recovery) await driver.validate(record.configuration)
      signal.throwIfAborted()
      if (record.desired !== 'stopped') this.#checkComponent(record.component)
      dispatched = true
      return recovery ? driver.recover!(processIdentity(record), record.configuration, signal, record.desired, record.id)
        : driver.start(processIdentity(record), record.configuration, signal, record.id)
    }, (status, error) => {
      if (this.#closing) return
      void this.#serialize(record.id, async () => {
        const current = this.#records.find(item => item.id === record.id)!
        if (current.desired !== 'running' || this.#live.get(record.id) !== use) return
        // Ten minutes of running forget the restart streak, as for a container.
        const since = this.#since.get(record.id), stable = since !== undefined && this.#clock.now() - since >= stableRun
        const {restarts: held, ...rest} = current, ended: Service = {...rest, ...stable || !held ? {} : {restarts: held}, ...this.#result(use.handle), status}
        const temporary = !!(ended.temporary || driver.temporary)
        const saved = await this.#save({...ended, ...error === undefined && temporary ? {}
          : {reason: (error === undefined ? 'The service exited on its own' : error instanceof Error ? error.message : 'Service ended with failure') + this.#next({...ended, ...temporary ? {temporary: true} : {}})}})
        // Only a driver that can recover has a way to resolve an unknown end.
        if (!temporary && (status !== 'unknown' || driver.recover)) this.#converge(saved)
      }).catch(error => { this.#fault = error instanceof Error ? error.message : 'Service recording failed' })
    }, recovery)
    this.#live.set(record.id, use)
    try {
      await use.open()
      if (use.stopped) {
        this.#live.delete(record.id)
        const stopped = await this.#save({...definition, result: use.stopped.evidence, status: 'stopped'})
        this.#log.emit('info', 'service.recovered', {targetId: record.id, durationMs: this.#log.elapsed(started), outcome: 'stopped'})
        // Termination evidence is durable before admitting a different process.
        // The original service and its observed outcome remain in History.
        if (record.desired === 'running' && !record.temporary && !driver.temporary && !this.#lifetime.signal.aborted)
          return this.#start({...stopped, incarnation: (record.incarnation ?? 0) + 1}, driver)
        return stopped
      }
      this.#log.emit('info', 'service.opened', {targetId: record.id, durationMs: this.#log.elapsed(started), recovering: recovery, outcome: 'completed'})
      if (record.desired === 'stopped') {
        await use.close(); this.#live.delete(record.id)
        return await this.#save({...definition, ...this.#result(use.handle), status: 'stopped'})
      }
      this.#since.set(record.id, this.#clock.now())
      return await this.#save({ ...definition, status: 'running' })
    } catch (error) {
      this.#log.emit('warn', 'service.opened', {...logError(error), targetId: record.id, durationMs: this.#log.elapsed(started), recovering: recovery, outcome: 'failed'})
      try {await use.close(); this.#live.delete(record.id)}
      catch (cleanup) {
        const retained = await this.#save({...definition, ...this.#result(use.handle), status: 'unknown',
          reason: cleanup instanceof Error ? cleanup.message : 'Service termination is unconfirmed'})
        if (record.desired === 'stopped') return retained
        throw new AggregateError([error, cleanup], 'Service construction and cleanup are unconfirmed')
      }
      // Host closing before dispatch started nothing; restoration resumes on the next open.
      if (this.#lifetime.signal.aborted && (use.acquired || !dispatched))
        return this.#save({...definition, ...this.#result(use.handle), status: 'stopped'})
      const status = recovery || error instanceof ServiceUncertain
        || this.#lifetime.signal.aborted && dispatched && !(error instanceof ServiceRefusal) ? 'unknown' : 'failed'
      return this.#save({ ...definition, status,
        reason: (error instanceof Error ? error.message : 'Service start failed') + this.#next({...definition, status, ...driver.temporary ? {temporary: true} : {}}) })
    }
  }

  #save(record: Service): Promise<Service> {
    // Only journal publication is global. Independent driver IO never holds this
    // queue. Recheck capacity here against the latest committed reservations.
    const saved = this.#recording.then(async () => {
      if (this.#fault) throw new ServiceRefusal('Service storage is unavailable')
      const previous = this.#records.find(value => value.id === record.id)
      if (!previous) this.#checkComponent(record.component)
      const active = (value: Service) => value.desired === 'running' && !['failed', 'completed'].includes(value.status)
      if (!previous && this.#records.length >= 64
        || active(record) && (!previous || !active(previous)) && this.#records.filter(active).length >= 8)
        throw new ServiceRefusal('Service capacity reached')
      const next = [...this.#records.filter(value => value.id !== record.id), immutable(record)]
      let receipt
      try {receipt = await this.#state.set('machine.services', 'entries', this.#version, next)}
      catch (error) {this.#fault = error instanceof Error ? error.message : 'Service recording failed'; throw error}
      this.#records = next
      this.#version = receipt.version
      for (const listener of this.#listeners) {try {listener(record)} catch { /* Observers cannot change service intent. */ }}
      this.#log.emit(record.status === 'failed' || record.status === 'unknown' ? 'warn' : 'info', 'service.updated', {
        targetId: record.id, outcome: record.status, revision: this.#version})
      return record
    })
    this.#recording = saved.then(() => {}, () => {})
    return saved
  }

  watch(listener: (record: Service) => void): () => void {
    if (this.#closing || this.#listeners.size >= 64) throw new ServiceRefusal('Service observation is unavailable')
    this.#listeners.add(listener)
    return () => {this.#listeners.delete(listener)}
  }

  #checkComponent(component: Service['component']): void {
    if (component && (!this.#selected(component) || this.#records.some(record => record.component?.id === component.id
      && record.component.version !== component.version && ['starting', 'running', 'unknown'].includes(record.status))))
      throw new ServiceRefusal('Component selection is unavailable or its previous service termination is unconfirmed; no replacement was started')
  }

  // Explicit protocol owners can replace a lost session only after joining its
  // exact resource. Service identity stays stable; every incarnation is retained.
  async restart(id: string): Promise<Service> {
    await this.open()
    return this.#serialize(id, () => this.#restart(id))
  }
  async #restart(id: string): Promise<Service> {
    const record = this.#records.find(item => item.id === id)
    if (!record || record.desired !== 'running' || record.status === 'unknown'
      || record.component && !this.#selected(record.component)) throw new ServiceRefusal('Original service intent or termination is unavailable')
    const driver = this.#implementations.get(address([record.driver, record.binding]))
    if (!driver) throw new ServiceRefusal('Original service driver is unavailable')
    const live = this.#live.get(id)
    if (!live && ['starting', 'running'].includes(record.status)) throw new ServiceRefusal('Original live service is unavailable; no replacement was started')
    try {await live?.close(); this.#live.delete(id)}
    catch (error) {
      await this.#save({...record, status: 'unknown', reason: 'Original service cleanup is unconfirmed; no replacement was started'})
      throw error
    }
    this.#lifetime.signal.throwIfAborted()
    this.#restarting.get(id)?.abort.abort()
    const started = await this.#start({...record, incarnation: (record.incarnation ?? 0) + 1}, driver)
    if (!this.#live.has(id) && !started.temporary) this.#converge(started)
    return started
  }

  #result(handle: Readonly<Pick<ServiceHandle, 'result'>> | undefined): {result?: Json} {
    if (!handle?.result) return {}
    // Diagnostic failure cannot turn confirmed resource cleanup into an unknown
    // stop. Preserve the missing observation explicitly, without echoing secrets.
    try {
      const result = immutable(handle.result())
      if (JSON.stringify(result).length > 32768) throw new Error('Oversized service result')
      return {result}
    } catch {return {result: {status: 'unavailable', reason: 'The original service owner did not provide bounded terminal evidence'}}}
  }

  #ready(id: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    return this.#wait((async () => {
      await this.open()
      await this.#operations.get(id)
    })(), signal)
  }

  async #wait<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return operation
    const cancelled = Promise.withResolvers<never>()
    const abort = () => cancelled.reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, {once: true})
    try {return await Promise.race([operation, cancelled.promise])}
    finally {signal.removeEventListener('abort', abort)}
  }

  #serialize<T>(ids: string | readonly string[], operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.#closing || this.#fault || this.#queued >= 64) return Promise.reject(new Error('Service admission is unavailable'))
    const keys = [...new Set(typeof ids === 'string' ? [ids] : ids)]
    this.#queued++
    const result = Promise.all(keys.map(key => this.#operations.get(key))).then(operation)
    const tail = result.then(() => {}, () => {}).finally(() => {
      this.#queued--
      for (const key of keys) if (this.#operations.get(key) === tail) this.#operations.delete(key)
    })
    for (const key of keys) this.#operations.set(key, tail)
    return this.#wait(result, signal)
  }
}
