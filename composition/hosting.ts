import type {Machine} from '../machine/machine.ts'
import {Logger, logError} from '../utils/log.ts'
import {Services, ServiceRefusal, captureServiceDriver, type Service} from '../machine/services.ts'
import {ServiceConnections} from './service-connections.ts'
import {recipientSchema, type Recipient} from '../machine/endpoint.ts'
import {Schedules, scheduleDefinition, type ScheduleConfiguration} from '../machine/schedules.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Clock} from '../machine/control/clock.ts'
import {validateInput, InvalidParams, type ToolDefinition, type Schema} from '../machine/control/tool-definition.ts'
import {address, immutable, type Json} from '../machine/memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import type {HostChannel} from '../server/channel.ts'
import {HTTPError} from '../server/request.ts'
import {Refusal} from '../adapters/workspace/workspace.ts'
import {resolveSession, type SessionScope} from './session.ts'
import {InvocationRefusal} from '../machine/invocation-authority.ts'
import {processIOBytes, processProtocol} from '../components/computer/service.ts'
import {retiredInput, type HostedServiceDriver} from '../machine/service-driver.ts'
import type {DelegatedBindings} from './delegated-bindings.ts'

function captureDriver(driver: HostedServiceDriver): HostedServiceDriver {
  const {definition, delegation, connect, prepare, observe, delegated, retained} = driver
  const captured: HostedServiceDriver = Object.freeze({...captureServiceDriver(driver),
    ...(definition ? {definition: immutable(definition)} : {}),
    ...(delegation ? {delegation: immutable(delegation)} : {}),
    ...(connect ? {connect: connect.bind(driver)} : {}),
    ...(prepare ? {prepare: prepare.bind(driver)} : {}),
    ...(observe ? {observe: observe.bind(driver)} : {}),
    ...(delegated ? {delegated: (grants: readonly string[]) => {
      const variant = delegated.call(driver, grants)
      return {driver: variant.driver === driver ? captured : captureDriver(variant.driver), configuration: immutable(variant.configuration)}
    }} : {}),
    ...(retained ? {retained: (value: Json | undefined, ceiling: readonly string[] | undefined, offered?: ToolDefinition) => {
      const variant = retained.call(driver, value, ceiling, offered)
      return variant === driver ? captured : variant && captureDriver(variant)
    }} : {})})
  return captured
}
const toolDefinition = (value: unknown, name: string): value is ToolDefinition => isObject(value) && value.name === name && typeof value.description === 'string' && isObject(value.input)

// Assembly connects retained service intent to the two concrete host facilities.
// The web API invokes Machine admission, never a Tool implementation directly.
export class Hosting {
  // Version preimages retain delegation through the original driver. Other
  // implementation/schema changes still have to reproduce the complete Target.
  async grantsOf(machine: Machine, value: Json): Promise<unknown> {
    if (!isObject(value)) return undefined
    if (Array.isArray(value.grants)) return value.grants
    const versions = typeof value.driver === 'string' ? [value.driver]
      : Array.isArray(value.drivers) ? value.drivers.flatMap(item => isObject(item) && typeof item.version === 'string' ? [item.version] : []) : []
    for (const version of versions) {
      const data = await machine.value(version).catch(error => {
        if (error instanceof Error && error.message.startsWith('Unknown value')) return undefined
        throw error
      })
      if (isObject(data) && Array.isArray(data.grants)) return data.grants
    }
    return undefined
  }
  async close(): Promise<void> {
    try {await this.schedules.close()} finally {await this.resource.close?.()}
  }
  readonly services: Services
  readonly schedules: Schedules
  readonly connections: ServiceConnections
  readonly bindings: readonly Binding[]
  readonly resource: HostChannel
  readonly scheduleResource: HostChannel
  readonly delegated: (grants: readonly string[], captured?: Json) => Promise<DelegatedBindings>

  constructor(machine: Machine, clock: Clock, drivers: readonly HostedServiceDriver[], grants?: readonly string[], sessionScope?: SessionScope,
    selected?: (owner: NonNullable<Service['component']>) => boolean, log = Logger.silent()) {
    if (!machine.state) throw new Error('Hosting requires persistent state')
    drivers = drivers.map(captureDriver)
    // An accepted service or Target names an exact driver identity. Rebuild it
    // from its retained constructor input, as delegated Tool bindings are;
    // current grants are a ceiling, never a replacement for the admitted one.
    const value = (address: string) => machine.value(address).catch(error => {
      if (error instanceof Error && error.message.startsWith('Unknown value')) return undefined
      throw error
    })
    // A driver whose identity preimage was never retained is named by the
    // start Targets that installed agents pinned; their preimages hold the Tool
    // definition it was offered with.
    const offeredWith = async (tool: string, version: string) => {
      for (const target of machine.installations.flatMap(item => item.installation.bindings)) {
        if (target.id !== tool) continue
        const preimage = await value(target.version)
        if (isObject(preimage) && preimage.implementation === 'hosting-v1' && preimage.driver === version && toolDefinition(preimage.definition, tool)) return preimage.definition
      }
    }
    const retained = async (name: string, version: string, offered?: ToolDefinition) => {
      const captured = await value(version), driver = drivers.find(driver => driver.name === name)
      offered ??= captured === undefined && driver?.definition ? await offeredWith(driver.definition.name, version) : undefined
      const variant = driver?.retained?.(captured, grants, offered)
      return variant?.version === version ? variant : undefined
    }
    this.services = new Services(machine.state, drivers, clock, selected, log.with({machineId: machine.id}), async (name, version) => {
      const variant = await retained(name, version)
      variant?.connect?.(this.connections)
      return variant
    })
    const connectName = 'machine.service.connect'
    this.connections = new ServiceConnections(machine, this.services, connectName, clock)
    for (const driver of drivers) driver.connect?.(this.connections)
    this.schedules = new Schedules(machine, clock, log)
    const launch = async (definition: ToolDefinition, driver: HostedServiceDriver, input: unknown, call: {id: string; signal: AbortSignal}, previous?: Service) => {
      // Arguments are judged before any effect: a refusal, never an unknown outcome.
      try {validateInput(definition, input)}
      catch (error) {return {isError: true, content: {error: error instanceof Error ? error.message : 'Invalid service configuration'}}}
      call.signal.throwIfAborted()
      const configuration = input as {name: string; scope?: 'session'}
      let sessionId: string | undefined = previous?.sessionId
      let prepared: Json
      // Reuse driver validation before admission. This phase has no launch or
      // journal effect; failures during service admission still propagate.
      try {
        if (configuration.scope === 'session') {
          const context = await resolveSession(machine, call.id, previous ? "machine.service.replace" : definition.name, 'context', sessionScope)
          if ('error' in context) throw new Error(context.error)
          sessionId = context.session
        }
        prepared = driver.prepare ? await driver.prepare(input as Json, call) : input as Json
        await driver.validate(prepared)
      } catch (error) {
        call.signal.throwIfAborted()
        return {isError: true, content: {error: error instanceof Error ? error.message : 'Invalid service configuration'}}
      }
      const record = await this.services.start(configuration.name, driver.name, prepared, call.id, call.signal, sessionId, undefined, previous?.id, driver.version)
      // The readiness of a declared HTTP interface is part of the receipt.
      const live = record.status === 'running' ? await this.services.read(record.id).catch(() => undefined) : undefined
      const ready = isObject(live) && typeof live.ready === 'boolean' ? {ready: live.ready} : {}
      return {isError: record.status !== 'running', content: {...record, ...ready}}
    }
    const startConfiguration = (definition: ToolDefinition, driver: HostedServiceDriver) => ({implementation: 'hosting-v1', definition, driver: driver.version, ...(sessionScope ? {sessionScope: sessionScope.version} : {})})
    const start = (definition: ToolDefinition, driver: HostedServiceDriver): Binding => ({id: definition.name,
      version: address(startConfiguration(definition, driver)),
      tool: {definition, ...(driver.delegation ? {delegation: driver.delegation} : {}), observe: callId => {
        const service = this.services.observe(callId)
        return driver.observe ? driver.observe(service) : service
      }, execute: (input, call) => launch(definition, driver, input, call)},
    })
    const control = (name: string, description: string, properties: Record<string, Schema>, required: string[], operation: (input: Record<string, Json>, call: {id: string; signal: AbortSignal}) => Promise<Json>, ceiling = grants) => {
      const definition: ToolDefinition = {name, description, input: {type: 'object', properties, required, additionalProperties: false}, output: {type: 'object'}}
      return {id: name, version: address({implementation: 'hosting-v1', definition, ...(name === connectName ? {grants: ceiling ?? null} : {})}), tool: {definition,
        ...(name.startsWith('machine.schedule.') ? {recover: async (_: unknown, call: {id: string}) => {
          const content = name === 'machine.schedule.inspect' ? await this.schedules.read() : await this.schedules.receipt(call.id)
          return content === undefined ? undefined : {isError: false, content}
        }} : {}),
        ...(name === connectName && ceiling !== undefined ? {delegation: immutable({permissions: ceiling, defaults: []})} : {}), execute: async (input: Json | undefined, call: {id: string; signal: AbortSignal}) => {
        validateInput(definition, input); call.signal.throwIfAborted()
        try { return {isError: false, content: await operation(input as Record<string, Json>, call)} }
        catch (error) {
          if (!(error instanceof ServiceRefusal || error instanceof Refusal || error instanceof InvocationRefusal || error instanceof InvalidParams)) throw error
          return {isError: true, content: {error: error.message}}
        }
      }}}
    }
    const stop = control("machine.service.stop", 'Revoke a service and stop its locally owned resource. Data and history are retained. An unknown resource remains explicitly unconfirmed.', {id: {type: 'string'}}, ['id'], async input => this.services.stop(input.id as string))
    const pause = control("machine.schedule.pause", 'Pause future schedule occurrences. Accepted executions continue under their original limits.', {id: {type: 'string'}}, ['id'], async (input, call) => this.schedules.pause(input.id as string, call.signal, call.id))
    const replacement: ToolDefinition = {name: "machine.service.replace", description: "Replace one exact application service with a new revision. Supply its id from machine.service.inspect and the complete configuration accepted by its original serve or machine.service.start Tool. Validation happens first; the old resource is then stopped and its termination confirmed before the new one starts, allowing reuse of its port and data directory. This interrupts availability. A failed new start leaves the old service stopped; inspect the result before further action. A competing replacement of the same old ID is refused. History and data remain. To run a separate copy, use serve or machine.service.start with its own data and port. Never select a replacement by matching only a name or program.",
      input: {type: 'object', properties: {id: {type: 'string'}, configuration: {type: 'object', description: "Complete original start arguments including name; roots are ordinary strings, not retained $ref objects. Obtain the original configuration through machine.service.inspect and deliberately apply the intended changes."}}, required: ['id', 'configuration'], additionalProperties: false}, output: {type: 'object'}}
    const connect = (ceiling = grants) => control(connectName, `Connect a live service to machine IO. One consumer per service. With recipient, ${processProtocol} A resident execution retains its own state, while a prepared export starts fresh bounded work per message. This channel outlives the creating call/execution but ends at its original deadline, service stop or host shutdown; its request count is capped by the creating execution call allowance. Without recipient, deliver {service,connection,output} pages and {service,connection,closed:true,error?} to the caller input port for an authored protocol, ending with that execution. Returns a connection for explicitly recorded machine.service.write calls. Listening holds no Tool slot and performs no inference. Frames and writes are limited to ${processIOBytes} UTF-8 bytes including the newline. Read pages are independent of message size. Connections are never silently restored.`,
      {id: {type: 'string'}, recipient: recipientSchema}, ['id'],
      (input, call) => this.connections.connect(input.id as string, call.id, call.signal, input.recipient as Recipient | undefined, ceiling === undefined ? 'call' : 'delegation'), ceiling)
    // Suppliers finish activation in any order; the identity names their set.
    const replacementConfiguration = (drivers: readonly HostedServiceDriver[]) => ({implementation: 'service-replacement-v1', definition: replacement,
      drivers: drivers.map(driver => ({name: driver.name, version: driver.version})).toSorted((left, right) => left.name < right.name ? -1 : 1),
      ...(sessionScope ? {sessionScope: sessionScope.version} : {})})
    const replace = (drivers: readonly HostedServiceDriver[]): Binding =>
      ({id: replacement.name, version: address(replacementConfiguration(drivers)),
        tool: {definition: replacement,
          ...(drivers.some(driver => driver.delegation) ? {delegation: immutable({permissions: [...new Set(drivers.flatMap(driver => driver.delegation?.permissions ?? []))].sort(), defaults: []})} : {}),
          observe: callId => this.services.observe(callId), execute: async (input, call) => {
          validateInput(replacement, input)
          const args = input as {id: string; configuration: Json}
          const previous = (await this.services.list()).find(value => (value as Service).id === args.id) as Service | undefined
          const driver = drivers.find(driver => driver.name === previous?.driver)
          if (!previous || previous.component || !driver?.definition) return {isError: true, content: {error: 'Replacement requires an existing application service with an available driver. No service was changed.'}}
          // A configuration copied from machine.service.inspect holds what its driver
          // derived, such as captured authority or a retired restore input; only the
          // original start arguments are given again, and the driver derives the rest.
          const declared = driver.definition.input?.properties ?? {}
          const original = isObject(args.configuration)
            ? Object.fromEntries(Object.entries(retiredInput(args.configuration)).filter(([key]) => Object.hasOwn(declared, key))) : args.configuration
          try {return await launch(driver.definition, driver, original, call, previous)}
          catch (error) {
            if (!(error instanceof ServiceRefusal)) throw error
            return {isError: true, content: {error: error.message}}
          }
        }}})
    this.delegated = async (ceiling, captured) => {
      ceiling = Object.freeze([...ceiling])
      const binding = connect(ceiling), variants = drivers.map(driver => driver.delegated?.(ceiling) ?? {driver})
      const available = variants.map(item => item.driver)
      // A retained Target names its exact driver identity: supplied now, or
      // rebuilt from retained constructor input. It keeps the Tool text it was
      // accepted with; a reworded Tool does not strand an installed agent.
      const exact = async (name: string, version: string, offered?: ToolDefinition) =>
        available.find(driver => driver.name === name && driver.version === version) ?? await retained(name, version, offered)
      let selected = available
      const accepted = new Map<HostedServiceDriver, ToolDefinition>()
      if (isObject(captured) && captured.implementation === 'hosting-v1' && typeof captured.driver === 'string') {
        const owner = drivers.find(driver => driver.definition && toolDefinition(captured.definition, driver.definition.name))
        const original = owner && await exact(owner.name, captured.driver, captured.definition as ToolDefinition)
        if (original) {
          selected = selected.map(driver => driver.name === original.name ? original : driver)
          accepted.set(original, captured.definition as ToolDefinition)
        }
      }
      // Replacement captures a driver set as well as delegation. An unrelated
      // supplier appearing later cannot change that accepted set or grant it to
      // an old caller. Only exact versions can reconstruct it.
      let replacements = selected
      if (isObject(captured) && captured.implementation === 'service-replacement-v1' && Array.isArray(captured.drivers)) {
        const found = await Promise.all(captured.drivers.map(item => isObject(item) && typeof item.name === 'string' && typeof item.version === 'string'
          ? exact(item.name, item.version) : undefined))
        if (found.every((driver): driver is HostedServiceDriver => driver !== undefined)
          && new Set(found.map(driver => driver.name)).size === found.length) replacements = found
      }
      const offered = (driver: HostedServiceDriver) => accepted.get(driver) ?? driver.definition!
      return {configurations: [{implementation: 'hosting-v1', definition: binding.tool.definition, grants: ceiling},
        replacementConfiguration(replacements), ...variants.flatMap(item => 'configuration' in item ? [item.configuration] : []),
        ...selected.flatMap(driver => driver.definition ? [startConfiguration(offered(driver), driver)] : [])],
        bindings: [binding, replace(replacements), ...selected.flatMap(driver => driver.definition ? [start(offered(driver), driver)] : [])],
        activate: () => {for (const driver of new Set([...selected, ...replacements])) if (!drivers.includes(driver)) {
          driver.connect?.(this.connections); this.services.retain(driver)
        }}}
    }
    this.bindings = [...drivers.flatMap(driver => driver.definition ? [start(driver.definition, driver)] : []), replace(drivers),
      connect(),
      control("machine.service.write", "Write exact UTF-8 text to the live connection returned by machine.service.connect in this same execution. No newline is added. end closes stdin. A failed or interrupted write may be partial; never automatically repeat an uncertain write. Old connections cannot address replacement processes.",
        {connection: {type: 'string'}, chars: {type: 'string'}, end: {type: 'boolean'}}, ['connection'], async (input, call) => {
          await this.connections.write(input.connection as string, call.id, (input.chars as string | undefined) ?? '', input.end === true, call.signal)
          return {written: true}
        }),
      control("machine.service.inspect", 'Inspect retained service intent, current HTTP/process observations and IO connections. Compare desired state, observed status, configuration, process result and IO errors for the exact service ID. Output excerpts are bounded diagnostics, not complete logs or proof of application readiness. Unknown process outcomes do not establish termination or success; inspect the application independently before reporting its behavior.', {}, [], async () => ({items: await this.services.list(), io: this.connections.observations()})),
      stop, pause,
      control("machine.schedule.inspect", 'Inspect schedules, exact configurations, current versions, next occurrence times, counts, status and the execution IDs of their most recent occurrences. An active schedule has not necessarily run, and a completed schedule means no more occurrences will be admitted, not that every invocation succeeded. Inspect the referenced execution outcomes to establish work results.', {}, [], () => this.schedules.read()),
      control("machine.schedule.resume", 'Resume an explicitly paused schedule using the calling execution\'s resource grants. Discard elapsed recurring times; do not replay the time spent paused or reset counts. Completed and failed schedules require inspection and an explicit future configuration update. Accepted executions retain their original limits.',
        {id: {type: 'string'}}, ['id'], (input, call) => this.schedules.resume(input.id as string, {kind: 'call', call: call.id}, call.signal, call.id)),
      control("machine.schedule.update", 'Replace future schedule configuration using its exact ID and current version from machine.schedule.inspect. Supply the complete configuration and a future start. Counts and accepted work are retained; maxRuns must exceed already admitted occurrences. A paused schedule stays paused. The calling execution must cover the new recipient grants. No current execution is cancelled or retargeted.',
        {id: {type: 'string'}, version: {type: 'string'}, configuration: scheduleDefinition.input!}, ['id', 'version', 'configuration'],
        (input, call) => this.schedules.update(input.id as string, input.version as string, input.configuration as ScheduleConfiguration, call.id, {kind: 'call', call: call.id}, call.signal)),
      control("machine.schedule.next", 'Inspect or choose the next wake of a schedule owned by this calling session and its exact prepared export. With no start, return its configuration, current version and observed Unix millisecond clock as now; id is required only when this session owns several schedules. With start, supply that observed version and a future Unix millisecond time. Only timing changes: input, recurrence, rights, expiry, run count and execution limits stay fixed. This cannot change another session\'s schedule or resume paused/failed intent. A completed one-shot may choose another wake within its original bounds.',
        {id: {type: 'string'}, version: {type: 'string'}, start: {type: 'integer', minimum: 0}}, [],
        (input, call) => this.schedules.next(input, {kind: 'call', call: call.id}, call.signal)),
      control("machine.schedule.authorize", 'Authorize future occurrences of one retained schedule using the calling execution\'s own resource grants. Its exact prepared export, input, timing and existing admission receipts stay unchanged. This can restore a legacy schedule with no recorded authority; it cannot grant a more privileged recipient or replay accepted work. Inspect the schedule and its execution outcomes before authorizing its exact ID.',
        {id: {type: 'string'}}, ['id'], (input, call) => this.schedules.authorize(input.id as string, {kind: 'call', call: call.id}, call.signal, call.id)),
      {id: scheduleDefinition.name, version: address({implementation: 'schedules-v1', definition: scheduleDefinition}), tool: {definition: scheduleDefinition,
        recover: async (_, call) => {
          const content = await this.schedules.receipt(call.id)
          return content === undefined ? undefined : {isError: false, content}
        },
        execute: async (input, call) => {
          validateInput(scheduleDefinition, input); call.signal.throwIfAborted()
          try {return {isError: false, content: await this.schedules.create(input as ScheduleConfiguration, call.id, {kind: 'call', call: call.id}, call.signal)}}
          catch (error) {
            if (!(error instanceof InvocationRefusal || error instanceof InvalidParams)) throw error
            return {isError: true, content: {error: error.message}}
          }
        }}},
    ]
    // A service attached to a session lives while the session is open: its
    // close stops the service, as a process's exit ends what it owns.
    const attached = new Map<string, string>(), unwatch: (() => void)[] = []
    let reaping = Promise.resolve()
    const track = (item: Service) => item.desired === 'running' && item.sessionId !== undefined ? attached.set(item.id, item.sessionId) : attached.delete(item.id)
    const reap = () => {
      for (const [id, session] of attached) if (machine.inspect(machine.queries.latest(session)).closed) {
        attached.delete(id)
        reaping = reaping.then(() => this.services.stop(id)).then(() => {}, error => { if (machine.available) log.emit('warn', 'services.session-close', logError(error)) })
      }
    }
    this.resource = {name: 'services', open: async () => {
        await this.services.open(); await this.connections.open()
        for (const item of await this.services.list() as Service[]) track(item)
        unwatch.push(this.services.watch(track), machine.watch(error => { if (!error) reap() }))
        reap()
      },
      close: async () => { for (const stop of unwatch.splice(0)) stop(); await reaping; try { await this.connections.close() } finally { await this.services.close() } },
      endpoint: (id, signal) => this.services.endpoint(id, signal),
      read: async () => ({items: await this.services.list(), io: this.connections.observations(), ...(this.services.error ? {error: this.services.error} : {})}),
      send: async (value, signal) => {
        signal.throwIfAborted()
        // Reconciliation is an explicit administrative observation, not an
        // agent Tool for declaring its own uncertain effects successful.
        if (isObject(value) && value.action === 'reconcile') {
          if (!hasKeys(value, ['action', 'id', 'incarnation', 'reason']) || typeof value.id !== 'string'
            || typeof value.incarnation !== 'number' || typeof value.reason !== 'string') throw new HTTPError(400, 'Service reconciliation requires id, incarnation and reason')
          return this.services.reconcile(value.id, value.incarnation, value.reason)
        }
        if (isObject(value) && value.action === 'resume') {
          if (!hasKeys(value, ['action', 'id']) || typeof value.id !== 'string') throw new HTTPError(400, 'Service resume requires its exact id')
          return this.services.resume(value.id)
        }
        validateInput(stop.tool!.definition, value)
        return this.services.stop((value as {id: string}).id)
      },
      subscribe: async function* (signal) { while (!signal.aborted) { yield await this.read(signal); await clock.wait(1000, signal) } },
    }
    const scheduleAction: HostChannel['send'] = async (value, signal) => {
        signal.throwIfAborted()
        if (!isObject(value) || !['create', 'update', 'pause', 'resume'].includes(String(value.action))) throw new HTTPError(400, 'Choose a schedule action: create, update, pause or resume')
        const {action, requestId, ...input} = value
        const source = {kind: 'host' as const, permissions: immutable(grants ?? [])}
        if (action === 'create' || action === 'update') {
          if (typeof requestId !== 'string' || !requestId || requestId.length > 256) throw new HTTPError(400, 'Schedule changes require a bounded request identity')
          if (action === 'create') {
            if (!hasKeys(input, ['configuration'])) throw new HTTPError(400, 'Schedule creation requires configuration')
            return this.schedules.create(input.configuration as ScheduleConfiguration, requestId, source, signal)
          }
          const binding = this.bindings.find(item => item.id === 'machine.schedule.update')!
          if (!('tool' in binding)) throw new Error('Schedule update is unavailable')
          validateInput(binding.tool.definition, input)
          return this.schedules.update(input.id as string, input.version as string, input.configuration as ScheduleConfiguration, requestId, source, signal)
        }
        if (requestId !== undefined && (typeof requestId !== 'string' || !requestId || requestId.length > 256)) throw new HTTPError(400, 'Schedule changes require a bounded request identity')
        validateInput(pause.tool!.definition, input)
        return action === 'pause' ? this.schedules.pause(input.id as string, signal, requestId as string | undefined)
          : this.schedules.resume(input.id as string, source, signal, requestId as string | undefined)
    }
    this.scheduleResource = {name: 'schedules', open: () => this.schedules.run(), close: () => this.schedules.close(), read: () => this.schedules.read(),
      send: async (value, signal) => {
        try {return await scheduleAction(value, signal)}
        catch (error) {
          if (error instanceof InvocationRefusal) throw new HTTPError(409, error.message)
          if (error instanceof InvalidParams) throw new HTTPError(400, error.message)
          throw error
        }
      },
      subscribe: async function* (signal) { while (!signal.aborted) { yield await this.read(signal); await clock.wait(1000, signal) } },
    }
  }
}
